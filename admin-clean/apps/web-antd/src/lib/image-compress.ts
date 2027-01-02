/**
 * 上传前的图片压缩（M4）。
 *
 * 目标是「手机原图直传」而不是无条件重编码：
 * - 长边 2048：分享页与抽屉都不需要更大；
 * - WebP 0.82：肉眼无差的档位；
 * - 目标 ≤800KB：超了先降质量，再降边长，仍超就交当前结果（服务端仍卡 15MB）。
 *
 * 压缩完再走四步上传链路，所以 `byteSize` 声明的是压缩后的真实大小，
 * complete 的 HEAD 对账（M9）才能过得去。
 */
export const IMAGE_COMPRESS_MAX_EDGE = 2048;
export const IMAGE_COMPRESS_QUALITY = 0.82;
export const IMAGE_COMPRESS_TARGET_BYTES = 800 * 1024;

const MIN_QUALITY = 0.5;
const QUALITY_STEP = 0.1;
const MAX_ATTEMPTS = 4;
const SHRINK_FACTOR = 0.8;

/** 压缩只处理的输入：动图与矢量图没有有意义的「压小」语义。 */
const SKIPPED_TYPES = new Set(['image/gif', 'image/svg+xml']);

export interface ImageSource {
  close?: () => void;
  height: number;
  image: CanvasImageSource;
  width: number;
}

export interface ImageCompressDeps {
  encode: (
    source: ImageSource,
    width: number,
    height: number,
    quality: number,
  ) => Promise<Blob>;
  load: (file: File) => Promise<ImageSource>;
}

export interface ImageCompressOptions {
  maxEdge?: number;
  quality?: number;
  targetBytes?: number;
}

/** 按长边限制等比缩放；已经够小就不放大。 */
export function scaledDimensions(
  width: number,
  height: number,
  maxEdge: number,
): { height: number; width: number } {
  const longest = Math.max(width, height);
  if (longest <= 0 || longest <= maxEdge) {
    return { height: Math.max(1, Math.round(height)), width: Math.max(1, Math.round(width)) };
  }
  const ratio = maxEdge / longest;
  return {
    height: Math.max(1, Math.round(height * ratio)),
    width: Math.max(1, Math.round(width * ratio)),
  };
}

function canvasDeps(): ImageCompressDeps {
  return {
    async load(file) {
      const bitmap = await createImageBitmap(file);
      return {
        close: () => bitmap.close(),
        height: bitmap.height,
        image: bitmap,
        width: bitmap.width,
      };
    },
    async encode(source, width, height, quality) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('canvas 2d context is unavailable');
      context.drawImage(source.image, 0, 0, width, height);
      const blob = await new Promise<Blob | null>((resolve) => {
        canvas.toBlob((result) => resolve(result), 'image/webp', quality);
      });
      if (!blob) throw new Error('canvas failed to encode the image');
      return blob;
    },
  };
}

/** 压缩后的文件名：后缀跟着真实格式走，不留下「名叫 .jpg 其实是 webp」的坑。 */
export function compressedFileName(name: string): string {
  const base = name.replace(/\.[^./\\]+$/, '');
  return `${base || 'image'}.webp`;
}

export async function compressImage(
  file: File,
  deps: ImageCompressDeps = canvasDeps(),
  options: ImageCompressOptions = {},
): Promise<File> {
  const maxEdge = options.maxEdge ?? IMAGE_COMPRESS_MAX_EDGE;
  const quality = options.quality ?? IMAGE_COMPRESS_QUALITY;
  const targetBytes = options.targetBytes ?? IMAGE_COMPRESS_TARGET_BYTES;

  if (!file.type.startsWith('image/') || SKIPPED_TYPES.has(file.type)) return file;

  const source = await deps.load(file);
  try {
    let size = scaledDimensions(source.width, source.height, maxEdge);
    let currentQuality = quality;
    let blob = await deps.encode(source, size.width, size.height, currentQuality);

    for (let attempt = 0; attempt < MAX_ATTEMPTS && blob.size > targetBytes; attempt += 1) {
      if (currentQuality - QUALITY_STEP >= MIN_QUALITY) {
        currentQuality = Math.max(MIN_QUALITY, currentQuality - QUALITY_STEP);
      } else {
        size = {
          height: Math.max(1, Math.round(size.height * SHRINK_FACTOR)),
          width: Math.max(1, Math.round(size.width * SHRINK_FACTOR)),
        };
        currentQuality = quality;
      }
      blob = await deps.encode(source, size.width, size.height, currentQuality);
    }

    // 原图已经比压出来的还小、而且本来就不超目标：不为了「统一格式」把文件变大。
    if (blob.size >= file.size && file.size <= targetBytes) return file;

    return new File([blob], compressedFileName(file.name), {
      lastModified: Date.now(),
      type: 'image/webp',
    });
  } finally {
    source.close?.();
  }
}
