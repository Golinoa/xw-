import { describe, expect, it, vi } from 'vitest';

import {
  compressedFileName,
  compressImage,
  IMAGE_COMPRESS_MAX_EDGE,
  IMAGE_COMPRESS_TARGET_BYTES,
  type ImageCompressDeps,
  type ImageSource,
  scaledDimensions,
} from './image-compress';

/**
 * 压缩是「上传链路之前」的唯一一道体积约束：服务端只能事后 HEAD 对账，
 * 所以这里的数学与「压不下来时的兼就」必须钉住。
 */

function fakeDeps(options: {
  bytePerPixel?: number;
  height: number;
  width: number;
}): { deps: ImageCompressDeps; encoded: { height: number; quality: number; width: number }[] } {
  const encoded: { height: number; quality: number; width: number }[] = [];
  const perPixel = options.bytePerPixel ?? 0.25;
  const deps: ImageCompressDeps = {
    async load(): Promise<ImageSource> {
      return {
        height: options.height,
        image: {} as CanvasImageSource,
        width: options.width,
      };
    },
    async encode(_source, width, height, quality) {
      encoded.push({ height, quality, width });
      return new Blob([new Uint8Array(Math.round(width * height * quality * perPixel))], {
        type: 'image/webp',
      });
    },
  };
  return { deps, encoded };
}

function jpeg(bytes: number, name = 'photo.jpg'): File {
  return new File([new Uint8Array(bytes)], name, { type: 'image/jpeg' });
}

describe('scaledDimensions', () => {
  it('将长边限制到上限并保持比例', () => {
    expect(scaledDimensions(4000, 3000, IMAGE_COMPRESS_MAX_EDGE)).toEqual({
      height: 1536,
      width: 2048,
    });
    expect(scaledDimensions(3000, 4000, IMAGE_COMPRESS_MAX_EDGE)).toEqual({
      height: 2048,
      width: 1536,
    });
  });

  it('已经够小的图不放大', () => {
    expect(scaledDimensions(800, 600, IMAGE_COMPRESS_MAX_EDGE)).toEqual({
      height: 600,
      width: 800,
    });
  });
});

describe('compressImage', () => {
  it('4MB JPEG 压到 ≤800KB，长边 2048，输出 webp', async () => {
    const { deps, encoded } = fakeDeps({ height: 3000, width: 4000 });
    const result = await compressImage(jpeg(4 * 1024 * 1024), deps);

    expect(result.size).toBeLessThanOrEqual(IMAGE_COMPRESS_TARGET_BYTES);
    expect(result.type).toBe('image/webp');
    expect(result.name).toBe('photo.webp');
    expect(encoded[0]).toMatchObject({ height: 1536, width: 2048 });
  });

  it('一次压不到目标就先降质量再降边长，不会死循环', async () => {
    // 每像素 4 字节：首轮 2048x1536 远大于目标，必须继续降。
    const { deps, encoded } = fakeDeps({ bytePerPixel: 4, height: 3000, width: 4000 });
    const result = await compressImage(jpeg(4 * 1024 * 1024), deps);

    expect(encoded.length).toBeGreaterThan(1);
    expect(encoded.length).toBeLessThanOrEqual(5);
    // 降过边长：存在小于 2048 的宽度。
    expect(encoded.some((frame) => frame.width < 2048)).toBe(true);
    expect(result.type).toBe('image/webp');
  });

  it('非图片与动图原样返回，不假装压缩过', async () => {
    const load = vi.fn();
    const deps: ImageCompressDeps = { encode: vi.fn(), load };
    const pdf = new File([new Uint8Array(10)], 'a.pdf', { type: 'application/pdf' });
    const gif = new File([new Uint8Array(10)], 'a.gif', { type: 'image/gif' });

    await expect(compressImage(pdf, deps)).resolves.toBe(pdf);
    await expect(compressImage(gif, deps)).resolves.toBe(gif);
    expect(load).not.toHaveBeenCalled();
  });

  it('原图本来就小且压完更大时，保留原图', async () => {
    // 每像素 2 字节，且源图很小：编码结果远大于原文件。
    const { deps } = fakeDeps({ bytePerPixel: 2, height: 300, width: 300 });
    const original = jpeg(1024, 'small.jpg');

    await expect(compressImage(original, deps)).resolves.toBe(original);
  });
});

describe('compressedFileName', () => {
  it('把任意后缀换成 .webp', () => {
    expect(compressedFileName('风景.JPG')).toBe('风景.webp');
    expect(compressedFileName('no-extension')).toBe('no-extension.webp');
  });
});
