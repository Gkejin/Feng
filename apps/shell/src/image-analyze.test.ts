import { Buffer } from 'node:buffer';
import { describe, expect, it, vi } from 'vitest';
import { analyzeImage, type ImageAnalysis } from './image-analyze';

type FakeNativeImage = Parameters<typeof analyzeImage>[1];

function solidNative(red: number, green: number, blue: number, alpha = 255) {
  const data = Buffer.alloc(24 * 24 * 4);
  for (let index = 0; index < 24 * 24; index += 1) {
    data.set([red, green, blue, alpha], index * 4);
  }
  const resize = vi.fn(() => ({
    toBitmap: () => ({ width: 24, height: 24, data }),
    toPNG: () => Buffer.from('thumbnail-png'),
  }));
  return {
    nativeImage: {
      createFromBuffer: vi.fn(() => ({
        getSize: () => ({ width: 640, height: 480 }),
        resize,
      })),
    } as unknown as FakeNativeImage,
    resize,
  };
}

describe('analyzeImage', () => {
  it('缩到缩略图档位并识别全部主色', () => {
    const colors: [number, number, number, string][] = [
      [255, 0, 0, 'red'],
      [255, 128, 0, 'orange'],
      [255, 255, 0, 'yellow'],
      [0, 255, 0, 'green'],
      [0, 255, 255, 'cyan'],
      [0, 0, 255, 'blue'],
      [128, 0, 255, 'purple'],
      [255, 0, 255, 'pink'],
      [0, 0, 0, 'black'],
      [255, 255, 255, 'white'],
      [128, 128, 128, 'gray'],
    ];
    for (const [red, green, blue, color] of colors) {
      const { nativeImage, resize } = solidNative(red, green, blue);
      expect(analyzeImage(Buffer.from('fake'), nativeImage).color).toBe(color);
      expect(resize).toHaveBeenCalledWith({ width: 96, height: 72 });
    }
  });

  it('宽高返回原图尺寸，缩略图是 PNG data URL', () => {
    const { nativeImage } = solidNative(0, 0, 0);
    const analysis = analyzeImage(Buffer.from('fake'), nativeImage);
    expect(analysis.width).toBe(640);
    expect(analysis.height).toBe(480);
    expect(analysis.thumbnail.startsWith('data:image/png;base64,')).toBe(true);
  });

  it('原图比缩略图档位小就按原尺寸缩，不放大', () => {
    const resize = vi.fn(() => ({
      toBitmap: () => ({ width: 40, height: 30, data: Buffer.alloc(40 * 30 * 4, 255) }),
      toPNG: () => Buffer.from('png'),
    }));
    const nativeImage = {
      createFromBuffer: () => ({
        getSize: () => ({ width: 40, height: 30 }),
        resize,
      }),
    } as unknown as FakeNativeImage;
    expect(analyzeImage(Buffer.alloc(0), nativeImage).color).toBe('white');
    expect(resize).toHaveBeenCalledWith({ width: 40, height: 30 });
  });

  it('按饱和度与明度返回五种风格', () => {
    const styles: [number, number, number, string][] = [
      [255, 0, 0, '鲜艳'],
      [150, 130, 150, '柔和'],
      [255, 255, 180, '明亮'],
      [70, 0, 0, '暗色'],
      [128, 128, 128, '黑白'],
    ];
    for (const [red, green, blue, style] of styles) {
      expect(analyzeImage(Buffer.alloc(0), solidNative(red, green, blue).nativeImage).style).toBe(
        style,
      );
    }
  });

  it('忽略全透明像素，无效位图报错', () => {
    expect(() => analyzeImage(Buffer.alloc(0), solidNative(255, 0, 0, 0).nativeImage)).toThrow(
      '没有可见像素',
    );
    const nativeImage = {
      createFromBuffer: () => ({
        getSize: () => ({ width: 32, height: 32 }),
        resize: () => ({
          toBitmap: () => ({ width: 0, height: 0, data: Buffer.alloc(0) }),
          toPNG: () => Buffer.from('png'),
        }),
      }),
    } as unknown as FakeNativeImage;
    expect(() => analyzeImage(Buffer.alloc(0), nativeImage)).toThrow('位图');
  });

  it('位图是 Buffer 时用 getSize 和像素数据，没有 PNG 时缩略图为空串', () => {
    const data = Buffer.alloc(4 * 4 * 4);
    for (let index = 0; index < 16; index += 1) data.set([0, 0, 255, 255], index * 4);
    const nativeImage = {
      createFromBuffer: () => ({
        getSize: () => ({ width: 80, height: 60 }),
        resize: () => ({
          getSize: () => ({ width: 4, height: 4 }),
          toBitmap: () => data,
        }),
      }),
    } as unknown as FakeNativeImage;
    const analysis: ImageAnalysis = analyzeImage(Buffer.alloc(0), nativeImage);
    expect(analysis.color).toBe('blue');
    expect(analysis.thumbnail).toBe('');
  });

  it('读不出原图尺寸就报错', () => {
    const nativeImage = {
      createFromBuffer: () => ({
        getSize: () => ({ width: 0, height: 0 }),
        resize: () => ({
          toBitmap: () => ({ width: 24, height: 24, data: Buffer.alloc(24 * 24 * 4) }),
        }),
      }),
    } as unknown as FakeNativeImage;
    expect(() => analyzeImage(Buffer.alloc(0), nativeImage)).toThrow('尺寸');
  });

  it('坏图片：getSize 缺失或位图数据长度不够都报错', () => {
    const noSize = {
      createFromBuffer: () => ({
        resize: () => ({
          toBitmap: () => ({ width: 24, height: 24, data: Buffer.alloc(24 * 24 * 4) }),
        }),
      }),
    } as unknown as FakeNativeImage;
    expect(() => analyzeImage(Buffer.alloc(0), noSize)).toThrow('尺寸');
    const shortData = {
      createFromBuffer: () => ({
        getSize: () => ({ width: 40, height: 30 }),
        resize: () => ({
          toBitmap: () => ({ width: 24, height: 24, data: Buffer.alloc(4) }),
        }),
      }),
    } as unknown as FakeNativeImage;
    expect(() => analyzeImage(Buffer.alloc(0), shortData)).toThrow('位图');
  });
});
