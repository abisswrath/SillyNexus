import { MAX_IMAGE_DECODE_BYTES, putImage, sniffImageFormat } from './media.ts';

export const MAX_IMAGE_SIDE = 1600;
export const MIN_SAVING = 0.15;
/** Images at or below this size that already fit are never touched. */
export const SMALL_IMAGE_BYTES = 150 * 1024;
export const WEBP_QUALITY = 0.9;

export interface ImageCodec {
  /** Pixel size of the image, or null when it cannot be decoded. */
  size(blob: Blob): Promise<{ width: number; height: number } | null>;
  /** Re-encodes at the given size, keeping any transparency: to WebP, or to what this browser can write. Null on failure. */
  encode(blob: Blob, width: number, height: number, quality: number): Promise<Blob | null>;
}

export interface OptimizeOptions {
  enabled?: boolean;
  maxSide?: number;
  minSaving?: number;
  quality?: number;
  codec?: ImageCodec;
}

export interface OptimizedImage {
  bytes: Uint8Array;
  type: string;
  width: number;
  height: number;
  optimized: boolean;
}

/** Resizing can leave an edge a shade below fully opaque. */
function opaque(ctx: OffscreenCanvasRenderingContext2D, width: number, height: number): boolean {
  const { data } = ctx.getImageData(0, 0, width, height);
  for (let i = 3; i < data.length; i += 4) if (data[i]! < 250) return false;
  return true;
}

/** Browser codec: decodes with createImageBitmap and encodes with OffscreenCanvas; null where those are missing. */
export const browserCodec: ImageCodec = {
  async size(blob) {
    if (typeof createImageBitmap !== 'function') return null;
    try {
      const bmp = await createImageBitmap(blob);
      const out = { width: bmp.width, height: bmp.height };
      bmp.close();
      return out;
    } catch {
      return null;
    }
  },
  async encode(blob, width, height, quality) {
    if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas === 'undefined') return null;
    let bmp: ImageBitmap | null = null;
    try {
      bmp = await createImageBitmap(blob);
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bmp, 0, 0, width, height);
      const out = await canvas.convertToBlob({ type: 'image/webp', quality });
      // Safari cannot write WebP and answers with a PNG. A picture without transparency is much smaller as a JPEG.
      return out.type !== 'image/webp' && opaque(ctx, width, height) ? await canvas.convertToBlob({ type: 'image/jpeg', quality }) : out;
    } catch {
      return null;
    } finally {
      bmp?.close();
    }
  },
};

/** Shrinks an upload before it is stored: long side at most `maxSide` (never upscaled), re-encoded only when that
 * saves at least `minSaving`. GIFs, small images and every failure return the original bytes untouched.
 * Sniffs only the format header before downscaling so valid >8 MB PNGs can be optimized below the 8 MB storage cap.
 */
export async function optimizeImage(blob: Blob, opts: OptimizeOptions = {}): Promise<OptimizedImage> {
  const { enabled = true, maxSide = MAX_IMAGE_SIDE, minSaving = MIN_SAVING, quality = WEBP_QUALITY, codec = browserCodec } = opts;
  if (blob.size > MAX_IMAGE_DECODE_BYTES) {
    return { bytes: new Uint8Array(0), type: blob.type, width: 0, height: 0, optimized: false };
  }
  const original = new Uint8Array(await blob.arrayBuffer());
  const kind = sniffImageFormat(original);
  const keep = (width = 0, height = 0): OptimizedImage => ({ bytes: original, type: kind.ok ? kind.type : blob.type, width, height, optimized: false });
  if (!enabled || !kind.ok || kind.type === 'image/gif') return keep();
  const dims = await codec.size(blob);
  if (!dims || dims.width < 1 || dims.height < 1) return keep();
  const scale = Math.min(1, maxSide / Math.max(dims.width, dims.height));
  if (scale === 1 && original.length <= SMALL_IMAGE_BYTES) return keep(dims.width, dims.height);
  const width = Math.max(1, Math.round(dims.width * scale));
  const height = Math.max(1, Math.round(dims.height * scale));
  const encoded = await codec.encode(blob, width, height, quality);
  if (!encoded?.size || encoded.size > original.length * (1 - minSaving)) return keep(dims.width, dims.height);
  return { bytes: new Uint8Array(await encoded.arrayBuffer()), type: encoded.type, width, height, optimized: true };
}

let optimizeUploads = true;

/** The "Optimise uploaded images" device preference; App keeps it in sync with the presentation settings. */
export function setOptimizeUploads(on: boolean): void {
  optimizeUploads = on;
}

/** Whether this device optimises uploaded images (package imports follow the same preference). */
export function optimizeUploadsEnabled(): boolean {
  return optimizeUploads;
}

/** Stores an uploaded image through the active media store, optimised when the device preference is on. */
export async function putUploadedImage(file: Blob): Promise<{ ok: true; id: string } | { ok: false; reason: string }> {
  const out = await optimizeImage(file, { enabled: optimizeUploads });
  return putImage(out.optimized ? new Blob([out.bytes as BlobPart], { type: out.type }) : file);
}
