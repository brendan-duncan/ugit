import * as THREE from 'three';
import { TGALoader } from 'three/addons/loaders/TGALoader.js';
import { TIFFLoader } from 'three/addons/loaders/TIFFLoader.js';
import { EXRLoader } from 'three/addons/loaders/EXRLoader.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { DDSLoader } from 'three/addons/loaders/DDSLoader.js';
import { readPsd } from 'ag-psd';

/** Pixels ready for a canvas: 8-bit RGBA, top row first. */
function pixelsToPng(data: ArrayLike<number>, width: number, height: number): string {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const image = new ImageData(width, height);
  image.data.set(data);
  canvas.getContext('2d').putImageData(image, 0, 0);
  return canvas.toDataURL('image/png');
}

/**
 * Draw a texture at its own size with the GPU, which is what can read compressed
 * and floating point formats.
 */
function textureToPng(texture: THREE.Texture, width: number, height: number, options: { topDown: boolean; linear: boolean }): string {
  const renderer = new THREE.WebGLRenderer({ alpha: true, premultipliedAlpha: false });
  const geometry = new THREE.PlaneGeometry(2, 2);
  const material = new THREE.ShaderMaterial({
    uniforms: { map: { value: texture } },
    defines: { TOP_DOWN: options.topDown ? 1 : 0, LINEAR: options.linear ? 1 : 0 },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = TOP_DOWN == 1 ? vec2(uv.x, 1.0 - uv.y) : uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }`,
    // Stored values are shown as they are, except that linear light has to be
    // encoded for the screen. Brighter than white is clipped.
    fragmentShader: `
      uniform sampler2D map;
      varying vec2 vUv;
      void main() {
        vec4 color = texture2D(map, vUv);
        #if LINEAR == 1
          color.rgb = clamp(color.rgb, 0.0, 1.0);
          color.rgb = mix(1.055 * pow(color.rgb, vec3(1.0 / 2.4)) - 0.055, 12.92 * color.rgb, step(color.rgb, vec3(0.0031308)));
        #endif
        gl_FragColor = color;
      }`,
    blending: THREE.NoBlending,
    depthTest: false,
    toneMapped: false,
  });

  try {
    const limit = renderer.capabilities.maxTextureSize;
    if (width > limit || height > limit)
      throw new Error(`${width} × ${height} is larger than the graphics driver can show.`);
    texture.minFilter = texture.magFilter = THREE.NearestFilter;
    texture.generateMipmaps = false;
    texture.flipY = false;
    texture.needsUpdate = true;
    renderer.setSize(width, height, false);
    renderer.render(new THREE.Scene().add(new THREE.Mesh(geometry, material)), new THREE.Camera());
    const error = renderer.getContext().getError();
    if (error)
      throw new Error(`The graphics driver couldn't read this texture (error ${error}).`);
    return renderer.domElement.toDataURL('image/png');
  } finally {
    texture.dispose();
    geometry.dispose();
    material.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }
}

interface BlockFormat {
  format: THREE.CompressedPixelFormat;
  blockBytes: number;
  linear?: boolean;
}

const BC1: BlockFormat = { format: THREE.RGBA_S3TC_DXT1_Format, blockBytes: 8 };
const BC2: BlockFormat = { format: THREE.RGBA_S3TC_DXT3_Format, blockBytes: 16 };
const BC3: BlockFormat = { format: THREE.RGBA_S3TC_DXT5_Format, blockBytes: 16 };
const BC4: BlockFormat = { format: THREE.RED_RGTC1_Format, blockBytes: 8 };
const BC5: BlockFormat = { format: THREE.RED_GREEN_RGTC2_Format, blockBytes: 16 };
const BC7: BlockFormat = { format: THREE.RGBA_BPTC_Format, blockBytes: 16 };

const DDS_FOURCC: Record<string, BlockFormat> = {
  DXT1: BC1, DXT2: BC2, DXT3: BC2, DXT4: BC3, DXT5: BC3, ATI1: BC4, BC4U: BC4, ATI2: BC5, BC5U: BC5,
};

// By DXGI_FORMAT, from the extended header newer files have.
const DDS_DXGI: Record<number, BlockFormat> = {
  70: BC1, 71: BC1, 72: BC1, 73: BC2, 74: BC2, 75: BC2, 76: BC3, 77: BC3, 78: BC3,
  79: BC4, 80: BC4, 82: BC5, 83: BC5,
  95: { format: THREE.RGB_BPTC_UNSIGNED_Format, blockBytes: 16, linear: true },
  96: { format: THREE.RGB_BPTC_SIGNED_Format, blockBytes: 16, linear: true },
  97: BC7, 98: BC7, 99: BC7,
};

/** The largest mip of a DDS; for a cube map or array, of its first image. */
function ddsToPng(bytes: Buffer, buffer: ArrayBuffer): string {
  if (bytes.length < 128 || bytes.toString('latin1', 0, 4) !== 'DDS ')
    throw new Error("This isn't a valid DDS file.");
  const height = bytes.readUInt32LE(12);
  const width = bytes.readUInt32LE(16);
  const fourCC = bytes.toString('latin1', 84, 88);
  const isExtended = fourCC === 'DX10' && bytes.length >= 148;
  const dxgi = isExtended ? bytes.readUInt32LE(128) : 0;
  const block = isExtended ? DDS_DXGI[dxgi] : DDS_FOURCC[fourCC];

  if (block) {
    const offset = isExtended ? 148 : 128;
    const size = Math.ceil(width / 4) * Math.ceil(height / 4) * block.blockBytes;
    if (offset + size > bytes.length)
      throw new Error('This DDS file is incomplete.');
    const mip = { data: new Uint8Array(buffer, offset, size), width, height };
    const texture = new THREE.CompressedTexture([mip], width, height, block.format);
    return textureToPng(texture, width, height, { topDown: true, linear: !!block.linear });
  }

  // RGBA8 and BGRA8, which are just pixels.
  if ([28, 29, 87, 91].includes(dxgi)) {
    const pixels = new Uint8ClampedArray(buffer.slice(148, 148 + width * height * 4));
    if (dxgi >= 87) {
      for (let i = 0; i < pixels.length; i += 4)
        [pixels[i], pixels[i + 2]] = [pixels[i + 2], pixels[i]];
    }
    return pixelsToPng(pixels, width, height);
  }

  const parsed = new DDSLoader().parse(buffer, false);
  if ((parsed.format as number) !== THREE.RGBAFormat || !parsed.mipmaps[0])
    throw new Error("This kind of DDS texture isn't supported.");
  return pixelsToPng(parsed.mipmaps[0].data as unknown as Uint8Array, width, height);
}

/** Convert an image the browser can't show to a PNG data URL. */
export function decodeToPng(extension: string, bytes: Buffer): string {
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  switch (extension) {
    case 'tga': {
      const image = new TGALoader().parse(buffer);
      return pixelsToPng(image.data as Uint8Array, image.width, image.height);
    }
    case 'tif':
    case 'tiff': {
      const image = new TIFFLoader().parse(buffer);
      return pixelsToPng(image.data as Uint8Array, image.width, image.height);
    }
    case 'psd': {
      const { imageData } = readPsd(buffer, { useImageData: true, skipLayerImageData: true, skipThumbnail: true });
      if (!imageData)
        throw new Error('This PSD was saved without a flattened image, so there is nothing to show.');
      return pixelsToPng(imageData.data as ArrayLike<number>, imageData.width, imageData.height);
    }
    case 'exr':
    case 'hdr': {
      const isExr = extension === 'exr';
      const image: any = isExr ? new EXRLoader().parse(buffer) : new HDRLoader().parse(buffer);
      const texture = new THREE.DataTexture(image.data, image.width, image.height, image.format || THREE.RGBAFormat, image.type);
      return textureToPng(texture, image.width, image.height, { topDown: !isExr, linear: true });
    }
    case 'dds':
      return ddsToPng(bytes, buffer);
    default:
      throw new Error(`.${extension} images can't be decoded.`);
  }
}
