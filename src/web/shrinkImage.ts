// Receipt photos are shrunk in the browser before upload: a JPEG at quality 0.7 whose longest
// side is at most 1600 px. A phone photo of 4 to 12 MB becomes roughly 200 to 400 KB.
export const MAX_SIDE = 1600;
export const QUALITY = 0.7;

/** The size that fits within MAX_SIDE on the long side, keeping the shape. Never enlarges. */
export function fitWithin(width: number, height: number, max = MAX_SIDE): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Throws Error('unreadable_image') when the browser cannot decode the file. */
export async function shrinkImage(file: File): Promise<Blob> {
  let bitmap: ImageBitmap;
  try {
    // from-image applies the photo's EXIF rotation, so a portrait receipt stays upright.
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch (e) {
    // A browser that rejects the options argument throws a TypeError: try once without it.
    if (!(e instanceof TypeError)) throw new Error('unreadable_image');
    try {
      bitmap = await createImageBitmap(file);
    } catch {
      throw new Error('unreadable_image');
    }
  }
  try {
    const { width, height } = fitWithin(bitmap.width, bitmap.height);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('unreadable_image');
    ctx.drawImage(bitmap, 0, 0, width, height);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('unreadable_image'))), 'image/jpeg', QUALITY),
    );
  } finally {
    bitmap.close();
  }
}
