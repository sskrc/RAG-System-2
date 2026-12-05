import { MicroscopyError } from './types';

/** A JPEG as 8-bit RGBA, decoded by the browser (the planes of some CZI files and Topcon FDA B-scans are JPEGs). */
export async function decodeJpeg(bytes: Uint8Array): Promise<{ width: number; height: number; rgba: Uint8ClampedArray }> {
    let bitmap: ImageBitmap;
    try {
        bitmap = await createImageBitmap(new Blob([bytes as BlobPart], { type: 'image/jpeg' }));
    } catch {
        throw new MicroscopyError('UNSUPPORTED', 'a JPEG plane the browser cannot decode');
    }
    try {
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) throw new MicroscopyError('UNSUPPORTED', 'no 2D canvas');
        ctx.drawImage(bitmap, 0, 0);
        return { width: bitmap.width, height: bitmap.height, rgba: ctx.getImageData(0, 0, bitmap.width, bitmap.height).data };
    } finally {
        bitmap.close();
    }
}
