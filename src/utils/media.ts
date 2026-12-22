import path from 'path';

/** Kinds of file ugit can show as something other than text. */
export type MediaKind = 'image' | 'audio' | 'video' | 'model' | 'markdown' | 'table' | 'pdf' | 'font' | 'notebook';

/** Files bigger than this aren't previewed: they're held in memory whole. */
export const MAX_PREVIEW_BYTES = 256 * 1024 * 1024;

const MEDIA_TYPES: Record<string, { kind: MediaKind; mime: string }> = {
  png: { kind: 'image', mime: 'image/png' },
  jpg: { kind: 'image', mime: 'image/jpeg' },
  jpeg: { kind: 'image', mime: 'image/jpeg' },
  gif: { kind: 'image', mime: 'image/gif' },
  bmp: { kind: 'image', mime: 'image/bmp' },
  svg: { kind: 'image', mime: 'image/svg+xml' },
  ico: { kind: 'image', mime: 'image/x-icon' },
  webp: { kind: 'image', mime: 'image/webp' },
  avif: { kind: 'image', mime: 'image/avif' },
  // These are decoded by imageUrl.ts, not the browser.
  tif: { kind: 'image', mime: 'image/tiff' },
  tiff: { kind: 'image', mime: 'image/tiff' },
  tga: { kind: 'image', mime: 'image/x-tga' },
  psd: { kind: 'image', mime: 'image/vnd.adobe.photoshop' },
  exr: { kind: 'image', mime: 'image/x-exr' },
  hdr: { kind: 'image', mime: 'image/vnd.radiance' },
  dds: { kind: 'image', mime: 'image/vnd-ms.dds' },

  mp3: { kind: 'audio', mime: 'audio/mpeg' },
  wav: { kind: 'audio', mime: 'audio/wav' },
  ogg: { kind: 'audio', mime: 'audio/ogg' },
  oga: { kind: 'audio', mime: 'audio/ogg' },
  opus: { kind: 'audio', mime: 'audio/ogg' },
  m4a: { kind: 'audio', mime: 'audio/mp4' },
  aac: { kind: 'audio', mime: 'audio/aac' },
  flac: { kind: 'audio', mime: 'audio/flac' },
  weba: { kind: 'audio', mime: 'audio/webm' },

  mp4: { kind: 'video', mime: 'video/mp4' },
  m4v: { kind: 'video', mime: 'video/mp4' },
  // Chromium refuses video/quicktime but plays most .mov files as MP4.
  mov: { kind: 'video', mime: 'video/mp4' },
  webm: { kind: 'video', mime: 'video/webm' },
  ogv: { kind: 'video', mime: 'video/ogg' },

  glb: { kind: 'model', mime: 'model/gltf-binary' },
  gltf: { kind: 'model', mime: 'model/gltf+json' },
  fbx: { kind: 'model', mime: 'application/octet-stream' },
  usd: { kind: 'model', mime: 'model/vnd.usd' },
  usda: { kind: 'model', mime: 'model/vnd.usda' },
  usdc: { kind: 'model', mime: 'model/vnd.usd' },
  usdz: { kind: 'model', mime: 'model/vnd.usdz+zip' },
  obj: { kind: 'model', mime: 'model/obj' },
  stl: { kind: 'model', mime: 'model/stl' },
  ply: { kind: 'model', mime: 'application/octet-stream' },

  md: { kind: 'markdown', mime: 'text/markdown' },
  markdown: { kind: 'markdown', mime: 'text/markdown' },

  csv: { kind: 'table', mime: 'text/csv' },
  tsv: { kind: 'table', mime: 'text/tab-separated-values' },

  pdf: { kind: 'pdf', mime: 'application/pdf' },

  ttf: { kind: 'font', mime: 'font/ttf' },
  otf: { kind: 'font', mime: 'font/otf' },
  woff: { kind: 'font', mime: 'font/woff' },
  woff2: { kind: 'font', mime: 'font/woff2' },

  ipynb: { kind: 'notebook', mime: 'application/x-ipynb+json' },
};

// Previewable formats that are also text, so their diff is worth reading too.
const TEXT_EXTENSIONS = new Set(['md', 'markdown', 'gltf', 'obj', 'usda', 'csv', 'tsv', 'ipynb']);

export function fileExtension(filePath: string): string {
  return path.posix.extname((filePath || '').replace(/\\/g, '/')).slice(1).toLowerCase();
}

/** What kind of preview a path gets and its MIME type, or null for none. */
export function mediaType(filePath: string): { kind: MediaKind; mime: string } | null {
  const extension = fileExtension(filePath);
  return Object.prototype.hasOwnProperty.call(MEDIA_TYPES, extension) ? MEDIA_TYPES[extension] : null;
}

/** True for previewable files whose source is readable as a text diff. */
export function hasTextSource(filePath: string): boolean {
  return TEXT_EXTENSIONS.has(fileExtension(filePath));
}

/**
 * Resolve a reference made by a file in the repository (a texture, a README
 * image) to a repo-relative path. A leading slash means the repository root.
 * Returns null for anything that would leave the repository: file contents are
 * untrusted, and on Windows merely opening a \\server\share path sends the
 * user's credentials to it.
 */
export function resolveRepoPath(fromFile: string, reference: string): string | null {
  const ref = reference.replace(/\\/g, '/');
  const base = ref.startsWith('/') ? '' : path.posix.dirname(fromFile.replace(/\\/g, '/'));
  const resolved = path.posix.join(base, ref).replace(/^\/+/, '');
  if (!resolved || resolved === '.' || resolved === '..' || resolved.startsWith('../') || resolved.includes(':'))
    return null;
  return resolved;
}

/** True when the bytes are a Git LFS pointer rather than the file it stands for. */
export function isLfsPointer(bytes: Buffer): boolean {
  return bytes.length < 1024 && bytes.toString('latin1', 0, 40).startsWith('version https://git-lfs.github.com/spec');
}
