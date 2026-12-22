import { fileExtension, mediaType } from './media';

// Image formats the browser can't show.
const DECODED_EXTENSIONS = new Set(['tif', 'tiff', 'tga', 'psd', 'exr', 'hdr', 'dds']);

/**
 * A URL an <img> can show for an image's bytes. Formats the browser doesn't know
 * are converted to PNG first; the decoders are only loaded when one is needed.
 */
export async function imageDataUrl(filePath: string, bytes: Buffer): Promise<string> {
  if (DECODED_EXTENSIONS.has(fileExtension(filePath))) {
    const { decodeToPng } = await import('./imageDecoder');
    return decodeToPng(fileExtension(filePath), bytes);
  }
  return `data:${mediaType(filePath)?.mime};base64,${bytes.toString('base64')}`;
}
