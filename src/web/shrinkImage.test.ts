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

  it('retries once without options when the browser rejects imageOrientation with a TypeError', async () => {
    const calls: unknown[][] = [];
    vi.stubGlobal('createImageBitmap', vi.fn(async (...args: unknown[]) => {
      calls.push(args);
      if (args.length > 1) throw new TypeError('imageOrientation not supported');
      return { width: 2000, height: 1000, close() {} };
    }));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({ drawImage() {} }) as never);
    let size = [0, 0];
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, cb) {
      size = [this.width, this.height];
      cb(new Blob(['x'], { type: 'image/jpeg' }));
    });
    const blob = await shrinkImage(new File(['raw'], 'r.jpg', { type: 'image/jpeg' }));
    expect(blob.type).toBe('image/jpeg');
    expect(size).toEqual([1600, 800]);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toHaveLength(1);
  });

  it('a TypeError on the retry too is unreadable_image', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => {
      throw new TypeError('nope');
    }));
    await expect(shrinkImage(new File(['x'], 'x.jpg'))).rejects.toThrow('unreadable_image');
    expect(vi.mocked(createImageBitmap)).toHaveBeenCalledTimes(2);
  });

  it('rejects a file the browser cannot read as an image', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => {
      throw new Error('decode');
    }));
    await expect(shrinkImage(new File(['nope'], 'a.txt'))).rejects.toThrow('unreadable_image');
  });
});
