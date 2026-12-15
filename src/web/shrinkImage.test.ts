import { afterEach, describe, expect, it, vi } from 'vitest';
import { fitWithin, shrinkImage } from './shrinkImage';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('fitWithin', () => {
  it('keeps the shape and caps the long side at 1600', () => {
    expect(fitWithin(4000, 3000)).toEqual({ width: 1600, height: 1200 });
    expect(fitWithin(3000, 4000)).toEqual({ width: 1200, height: 1600 });
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 });
  });
});

describe('shrinkImage', () => {
  it('turns a 4000 x 3000 photo into a JPEG no larger than 1600 px on its long side, quality 0.7', async () => {
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 4000, height: 3000, close })));
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () => ({ drawImage }) as unknown as CanvasRenderingContext2D,
    );
    let drawn = { width: 0, height: 0, type: '', quality: 0 };
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, cb, type, quality) {
      drawn = { width: this.width, height: this.height, type: type ?? '', quality: quality as number };
      cb(new Blob(['x'], { type: 'image/jpeg' }));
    });

    const blob = await shrinkImage(new File(['raw'], 'receipt.png', { type: 'image/png' }));

    expect(blob.type).toBe('image/jpeg');
    expect(Math.max(drawn.width, drawn.height)).toBeLessThanOrEqual(1600);
    expect(drawn).toEqual({ width: 1600, height: 1200, type: 'image/jpeg', quality: 0.7 });
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 1600, 1200);
    expect(close).toHaveBeenCalled();
  });

  it('rejects a file the browser cannot read as an image', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => {
      throw new Error('decode');
    }));
    await expect(shrinkImage(new File(['nope'], 'a.txt'))).rejects.toThrow('unreadable_image');
  });
});
