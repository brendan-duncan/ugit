import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { LoadedModel, loadModel } from '../utils/modelLoader';
import type { LoadedSide } from './MediaPreview';

interface ModelInfo {
  label: string;
  // Lines describing the model, or why it couldn't be shown.
  details: string[];
  error?: string;
}

/** The parts of the 3D view the toolbar drives. */
interface Viewer {
  resetCamera: () => void;
  setWireframe: (on: boolean) => void;
  setAnimation: (name: string, playing: boolean) => void;
}

function describe(model: LoadedModel, size: THREE.Vector3): string[] {
  let vertices = 0;
  let triangles = 0;
  let meshes = 0;
  const materials = new Set<THREE.Material>();
  model.object.traverse((node: any) => {
    const position = node.geometry?.attributes.position;
    if (!position)
      return;
    const copies = node.isInstancedMesh ? node.count : 1;
    vertices += position.count * copies;
    if (node.isMesh) {
      meshes++;
      triangles += Math.floor((node.geometry.index?.count ?? position.count) / 3) * copies;
    }
    [].concat(node.material || []).forEach(material => materials.add(material));
  });

  const count = (n: number, noun: string) => `${n.toLocaleString()} ${noun}${n === 1 ? '' : 's'}`;
  const round = (n: number) => Number(n.toPrecision(4)).toLocaleString();
  const details = [
    `${count(triangles, 'triangle')}, ${vertices.toLocaleString()} ${vertices === 1 ? 'vertex' : 'vertices'}`,
    `${meshes.toLocaleString()} ${meshes === 1 ? 'mesh' : 'meshes'}, ${count(materials.size, 'material')}`,
    `${round(size.x)} × ${round(size.y)} × ${round(size.z)}`,
  ];
  if (model.missing.length > 0)
    details.push(`Not found: ${model.missing.slice(0, 3).join(', ')}${model.missing.length > 3 ? `, and ${model.missing.length - 3} more` : ''}`);
  return details;
}

/**
 * Models side by side in one view. They share a camera and a scale, so a
 * difference in size or shape between versions shows as one.
 */
function ModelView({ sides }: { sides: LoadedSide[] }): React.ReactElement {
  const viewportRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<Viewer | null>(null);
  const [infos, setInfos] = useState<ModelInfo[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [animations, setAnimations] = useState<string[]>([]);
  const [animation, setAnimation] = useState<string>('');
  const [playing, setPlaying] = useState<boolean>(false);
  const [wireframe, setWireframe] = useState<boolean>(false);

  useEffect(() => {
    const viewport = viewportRef.current;
    let disposed = false;
    let frame = 0;
    setInfos(null);
    setFailure(null);
    setAnimations([]);
    setAnimation('');
    setPlaying(false);
    setWireframe(false);

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch (error: any) {
      setFailure(`3D graphics aren't available: ${error?.message || error}`);
      return;
    }
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.setScissorTest(true);
    viewport.appendChild(renderer.domElement);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const room = new RoomEnvironment();
    const environment = pmrem.fromScene(room, 0.04);
    room.dispose();
    pmrem.dispose();

    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 1000);
    const controls = new OrbitControls(camera, renderer.domElement);
    const timer = new THREE.Timer();
    // One per side, in order; a side that fails to load leaves its scene empty.
    const scenes = sides.map(() => {
      const scene = new THREE.Scene();
      scene.environment = environment.texture;
      scene.environmentIntensity = 0.7;
      // The environment doesn't reach the older material types FBX and OBJ use.
      scene.add(new THREE.HemisphereLight(0xffffff, 0x666666, 1));
      const sun = new THREE.DirectionalLight(0xffffff, 1.5);
      sun.position.set(1, 2, 1.5);
      scene.add(sun);
      return scene;
    });
    const models: LoadedModel[] = [];
    const mixers: { mixer: THREE.AnimationMixer; clips: THREE.AnimationClip[] }[] = [];
    let isAnimating = false;
    let grid: THREE.GridHelper | null = null;
    const bounds = new THREE.Box3();

    const render = () => {
      frame = 0;
      if (disposed)
        return;
      timer.update();
      if (isAnimating) {
        mixers.forEach(({ mixer }) => mixer.update(timer.getDelta()));
        requestRender();
      }
      const width = viewport.clientWidth / scenes.length;
      const height = viewport.clientHeight;
      scenes.forEach((scene, i) => {
        renderer.setViewport(i * width, 0, width, height);
        renderer.setScissor(i * width, 0, width, height);
        renderer.render(scene, camera);
      });
    };
    // Drawn when something changes rather than continuously, to leave the GPU idle.
    const requestRender = () => {
      if (!frame && !disposed)
        frame = requestAnimationFrame(render);
    };
    controls.addEventListener('change', requestRender);

    const resize = () => {
      const { clientWidth, clientHeight } = viewport;
      if (!clientWidth || !clientHeight)
        return;
      renderer.setSize(clientWidth, clientHeight);
      camera.aspect = clientWidth / scenes.length / clientHeight;
      camera.updateProjectionMatrix();
      requestRender();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(viewport);
    resize();

    const resetCamera = () => {
      const sphere = bounds.getBoundingSphere(new THREE.Sphere());
      const radius = sphere.radius || 1;
      const halfFov = THREE.MathUtils.degToRad(camera.fov / 2);
      // The narrower direction decides how far back the camera has to be.
      const fit = Math.min(halfFov, Math.atan(Math.tan(halfFov) * camera.aspect));
      const distance = radius / Math.sin(fit);
      camera.near = radius / 100;
      camera.far = distance + radius * 100;
      camera.position.copy(sphere.center).add(new THREE.Vector3(0.6, 0.45, 1).normalize().multiplyScalar(distance));
      camera.updateProjectionMatrix();
      controls.target.copy(sphere.center);
      controls.maxDistance = radius * 50;
      controls.update();
      requestRender();
    };

    const load = async () => {
      const loaded = await Promise.all(sides.map(async (side, i): Promise<ModelInfo> => {
        try {
          const model = await loadModel(side.bytes, side.path, side.read, renderer, requestRender);
          if (disposed) {
            model.dispose();
            return null;
          }
          models.push(model);
          const box = new THREE.Box3().setFromObject(model.object);
          if (box.isEmpty())
            throw new Error('There is no geometry in this file.');
          scenes[i].add(model.object);
          bounds.union(box);
          mixers.push({ mixer: new THREE.AnimationMixer(model.object), clips: model.animations });
          return { label: side.label, details: describe(model, box.getSize(new THREE.Vector3())) };
        } catch (error: any) {
          console.error(`Error loading model ${side.path}:`, error);
          return { label: side.label, details: [], error: error?.message || String(error) };
        }
      }));
      if (disposed)
        return;

      if (!bounds.isEmpty()) {
        const sphere = bounds.getBoundingSphere(new THREE.Sphere());
        // Cells of a round size: 1, 10, 100... times the unit nearest the model's scale.
        const cell = Math.pow(10, Math.floor(Math.log10(sphere.radius || 1)));
        const cells = 2 * Math.ceil((sphere.radius || 1) * 2 / cell);
        grid = new THREE.GridHelper(cells * cell, cells, 0x808080, 0x808080);
        grid.material.transparent = true;
        grid.material.opacity = 0.3;
        grid.position.set(sphere.center.x, bounds.min.y, sphere.center.z);
        scenes.forEach((scene, i) => {
          if (!loaded[i].error)
            scene.add(i === 0 ? grid : grid.clone());
        });
      }
      setInfos(loaded);
      setAnimations(Array.from(new Set(mixers.flatMap(({ clips }) => clips.map(clip => clip.name)))));
      resetCamera();
    };
    load();

    viewerRef.current = {
      resetCamera,
      setWireframe: (on) => {
        models.forEach(model => model.object.traverse((node: any) => {
          for (const material of [].concat(node.material || [])) {
            if ('wireframe' in material)
              material.wireframe = on;
          }
        }));
        requestRender();
      },
      setAnimation: (name, play) => {
        mixers.forEach(({ mixer, clips }) => {
          const clip = clips.find(c => c.name === name);
          clips.filter(c => c !== clip).forEach(c => mixer.existingAction(c)?.stop());
          if (clip)
            mixer.clipAction(clip).play();
        });
        // Skip the time spent paused.
        timer.update();
        isAnimating = play;
        requestRender();
      },
    };

    return () => {
      disposed = true;
      viewerRef.current = null;
      cancelAnimationFrame(frame);
      observer.disconnect();
      controls.dispose();
      timer.dispose();
      models.forEach(model => model.dispose());
      grid?.dispose();
      environment.dispose();
      renderer.dispose();
      // Browsers only allow a few contexts at once; don't wait for garbage collection.
      renderer.forceContextLoss();
      renderer.domElement.remove();
    };
  }, [sides]);

  const toggleWireframe = () => {
    viewerRef.current?.setWireframe(!wireframe);
    setWireframe(!wireframe);
  };

  const animate = (name: string, play: boolean) => {
    viewerRef.current?.setAnimation(name, play);
    setAnimation(name);
    setPlaying(play);
  };

  if (failure)
    return <div className="media-preview-message media-preview-error">{failure}</div>;

  return (
    <div className="model-view">
      <div className="preview-toolbar">
        <button onClick={() => viewerRef.current?.resetCamera()} title="Drag to rotate, right-drag to pan, scroll to zoom">
          Reset View
        </button>
        <button className={wireframe ? 'active' : ''} onClick={toggleWireframe}>Wireframe</button>
        {animations.length > 0 && (
          <>
            <button onClick={() => animate(animation || animations[0], !playing)}>{playing ? 'Pause' : 'Play'}</button>
            <select value={animation || animations[0]} onChange={(e) => animate(e.target.value, true)} title="Animation">
              {animations.map(name => <option key={name} value={name}>{name || '(unnamed)'}</option>)}
            </select>
          </>
        )}
      </div>
      <div className="model-view-viewport" ref={viewportRef}>
        <div className="model-view-overlays" style={{ zIndex: 1 }}>
          {(infos || sides.map((side): ModelInfo => ({ label: side.label, details: ['Loading...'] }))).map(info => (
            <div key={info.label} className="model-view-overlay">
              <div className="model-view-overlay-label">{info.label}</div>
              {info.details.map(line => <div key={line}>{line}</div>)}
              {info.error && <div className="media-preview-error">{info.error}</div>}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export default ModelView;
