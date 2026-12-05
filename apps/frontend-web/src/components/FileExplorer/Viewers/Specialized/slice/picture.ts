import type { Picture } from './types';

/** A picture as a canvas at its own size (an encoded one is decoded by the browser). */
export const loadPicture = (picture: Picture): Promise<HTMLCanvasElement> => {
    if (picture.kind === 'raster') {
        const c = document.createElement('canvas');
        c.width = picture.width;
        c.height = picture.height;
        c.getContext('2d')?.putImageData(new ImageData(picture.rgba, picture.width, picture.height), 0, 0);
        return Promise.resolve(c);
    }
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(new Blob([picture.bytes as BlobPart], { type: picture.mime }));
        const img = new Image();
        img.onload = () => {
            URL.revokeObjectURL(url);
            const c = document.createElement('canvas');
            c.width = img.naturalWidth;
            c.height = img.naturalHeight;
            c.getContext('2d')?.drawImage(img, 0, 0);
            resolve(c);
        };
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('the browser cannot decode the picture')); };
        img.src = url;
    });
};
