import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { USDLoader } from 'three/addons/loaders/USDLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { MTLLoader } from 'three/addons/loaders/MTLLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';
import { TGALoader } from 'three/addons/loaders/TGALoader.js';
import { fileExtension, mediaType, resolveRepoPath } from './media';

type ReadFile = (repoPath: string) => Promise<Buffer | null>;

export interface LoadedModel {
  object: THREE.Object3D;
  animations: THREE.AnimationClip[];
  // Files the model refers to that couldn't be found.
  missing: string[];
  dispose: () => void;
}

// Stands in for the model's folder in the URLs the loaders build, so references
// to neighbouring files can be recognized and served from the repository.
const BASE_URL = 'ugit-model:/';
const EMPTY_URL = 'data:,';

function toArrayBuffer(bytes: Buffer): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function disposeObject(object: THREE.Object3D): void {
  object.traverse((node: any) => {
    node.geometry?.dispose();
    node.skeleton?.dispose();
    for (const material of [].concat(node.material || [])) {
      for (const value of Object.values(material)) {
        if (value instanceof THREE.Texture)
          value.dispose();
      }
      material.dispose();
    }
  });
}

/** The JSON part of a .gltf or .glb file. */
function readGltfJson(bytes: Buffer): any {
  try {
    const isBinary = bytes.toString('latin1', 0, 4) === 'glTF';
    return JSON.parse(isBinary ? bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)) : bytes.toString('utf8'));
  } catch {
    throw new Error("This isn't a valid glTF file.");
  }
}

/**
 * Load a model from memory. Textures and buffers it refers to are read through
 * `read`, so an old version is shown with the textures it had at the time.
 * `onUpdate` is called as textures arrive after the model itself.
 */
export async function loadModel(
  bytes: Buffer,
  filePath: string,
  read: ReadFile,
  renderer: THREE.WebGLRenderer,
  onUpdate: () => void
): Promise<LoadedModel> {
  const extension = fileExtension(filePath);
  // Object URLs of neighbouring files by the reference used for them; null when missing.
  const resolved = new Map<string, string | null>();
  const requested = new Set<string>();

  const manager = new THREE.LoadingManager(onUpdate, onUpdate);
  manager.addHandler(/\.tga$/i, new TGALoader(manager));
  manager.setURLModifier(url => {
    if (url.startsWith('blob:') || url.startsWith('data:'))
      return url;
    // Anything else, like an http URL, is refused: a preview shouldn't contact a server.
    if (!url.startsWith(BASE_URL)) {
      resolved.set(url, null);
      return EMPTY_URL;
    }
    const reference = url.slice(BASE_URL.length);
    requested.add(reference);
    return resolved.get(reference) || EMPTY_URL;
  });

  const readReference = async (reference: string): Promise<{ path: string; bytes: Buffer } | null> => {
    let decoded = reference;
    try {
      decoded = decodeURIComponent(reference);
    } catch {
      // Not URI-encoded, just a name with a % in it.
    }
    // Exporters often record a path from the artist's machine, so also look for
    // the bare file name beside the model and in the usual folder.
    const name = decoded.split(/[\\/]/).pop();
    const candidates = new Set([decoded, name, `textures/${name}`].map(ref => resolveRepoPath(filePath, ref)));
    for (const candidate of candidates) {
      const found = candidate && await read(candidate).catch((): null => null);
      if (found)
        return { path: candidate, bytes: found };
    }
    return null;
  };

  const resolveReferences = async (references: Iterable<string>): Promise<void> => {
    await Promise.all(Array.from(references).filter(ref => !resolved.has(ref)).map(async reference => {
      const file = await readReference(reference);
      resolved.set(reference, file && URL.createObjectURL(
        new Blob([toArrayBuffer(file.bytes)], { type: mediaType(file.path)?.mime })
      ));
    }));
  };

  const parse = async (): Promise<{ object: THREE.Object3D; animations: THREE.AnimationClip[] }> => {
    const data = toArrayBuffer(bytes);
    switch (extension) {
      case 'gltf':
      case 'glb': {
        const draco = new DRACOLoader();
        const ktx2 = new KTX2Loader().detectSupport(renderer);
        try {
          const gltf = await new GLTFLoader(manager)
            .setDRACOLoader(draco)
            .setKTX2Loader(ktx2)
            .setMeshoptDecoder(MeshoptDecoder)
            .parseAsync(data, BASE_URL);
          const scene = gltf.scene || gltf.scenes[0];
          if (!scene)
            throw new Error('This file has no scene in it.');
          return { object: scene, animations: gltf.animations };
        } finally {
          draco.dispose();
          ktx2.dispose();
        }
      }
      case 'fbx': {
        const group = new FBXLoader(manager).parse(data, BASE_URL);
        return { object: group, animations: group.animations };
      }
      case 'usd':
      case 'usda':
      case 'usdc':
      case 'usdz': {
        const group = await new Promise<THREE.Group>((resolve, reject) => {
          new USDLoader(manager).parse(data, BASE_URL, resolve, reject);
        });
        return { object: group, animations: group.animations };
      }
      case 'obj': {
        const text = bytes.toString('utf8');
        const loader = new OBJLoader(manager);
        const library = /^mtllib\s+(.+?)\s*$/m.exec(text);
        const materials = library && await readReference(library[1]);
        if (materials) {
          const creator = new MTLLoader(manager).parse(materials.bytes.toString('utf8'), BASE_URL);
          creator.preload();
          loader.setMaterials(creator);
        } else if (library) {
          resolved.set(library[1], null);
        }
        return { object: loader.parse(text), animations: [] };
      }
      case 'stl':
      case 'ply': {
        const geometry = extension === 'stl' ? new STLLoader().parse(data) : new PLYLoader().parse(data);
        const vertexColors = geometry.hasAttribute('color');
        // A PLY without faces is a point cloud.
        if (extension === 'ply' && !geometry.index)
          return { object: new THREE.Points(geometry, new THREE.PointsMaterial({ vertexColors, size: 2, sizeAttenuation: false })), animations: [] };
        // Exporters often leave STL's normals as zeros, so those are never relied on.
        if (extension === 'stl' || !geometry.hasAttribute('normal'))
          geometry.computeVertexNormals();
        const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
          color: vertexColors ? 0xffffff : 0xb0b0b0, vertexColors, roughness: 0.6, side: THREE.DoubleSide
        }));
        // STL comes from CAD and printing, where Z is up.
        if (extension === 'stl')
          mesh.rotation.x = -Math.PI / 2;
        return { object: mesh, animations: [] };
      }
      default:
        throw new Error(`.${extension} models can't be previewed.`);
    }
  };

  const revokeUrls = () => resolved.forEach(url => url && URL.revokeObjectURL(url));

  try {
    if (extension === 'gltf' || extension === 'glb') {
      // glTF lists what it needs up front, and can't be parsed without its buffers.
      const json = readGltfJson(bytes);
      const isLocal = (item: any) => item.uri && !/^(data|blob|https?):/i.test(item.uri);
      const buffers: string[] = (json.buffers || []).filter(isLocal).map((b: any) => b.uri);
      const images: string[] = (json.images || []).filter(isLocal).map((i: any) => i.uri);
      await resolveReferences(new Set([...buffers, ...images]));
      const missingBuffer = buffers.find(uri => !resolved.get(uri));
      if (missingBuffer)
        throw new Error(`The model's data file "${missingBuffer}" wasn't found.`);
    }

    let model = await parse();
    if (Array.from(requested).some(reference => !resolved.has(reference))) {
      // The other formats only reveal their textures while being parsed, and the
      // loaders want URLs right away, so read what was asked for and parse again.
      await resolveReferences(requested);
      if (Array.from(requested).some(reference => resolved.get(reference))) {
        disposeObject(model.object);
        model = await parse();
      }
    }

    return {
      ...model,
      animations: model.animations || [],
      missing: Array.from(resolved).filter(([, url]) => !url).map(([reference]) => reference),
      dispose: () => {
        disposeObject(model.object);
        revokeUrls();
      }
    };
  } catch (error) {
    revokeUrls();
    throw error;
  }
}
