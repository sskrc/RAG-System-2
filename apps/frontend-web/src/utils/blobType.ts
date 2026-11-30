/**
 * The type a `blob:` URL of bytes from a file may carry.
 *
 * A `blob:` URL is a document of the app's origin when it is opened in a tab
 * (a link's "open in new tab", an image's "open image in new tab"), and the
 * server's sandbox CSP does not come with it. So the type decides what the
 * bytes become: `text/html` or `image/svg+xml` would make them a page of the
 * app. Only raster images keep a type, because a browser draws them and runs
 * nothing in them; everything else is `application/octet-stream`, which a tab
 * saves instead of showing (security-review-2026-10-06.md SR-40).
 */

export const OPAQUE_BLOB_TYPE = 'application/octet-stream';

const RASTER_IMAGE_TYPES: Readonly<Record<string, string>> = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    jpe: 'image/jpeg',
    jfif: 'image/jpeg',
    png: 'image/png',
    gif: 'image/gif',
    webp: 'image/webp',
    bmp: 'image/bmp',
};

/** The type for an image with extension `ext`; anything not raster gets none. */
export const rasterImageBlobType = (ext: string): string =>
    RASTER_IMAGE_TYPES[ext.toLowerCase()] ?? OPAQUE_BLOB_TYPE;

/**
 * An SVG for an `<img>`, as a `data:` URL: its document has an opaque origin
 * of its own, so opening it in a tab does not make it a page of the app.
 */
export const svgDataUrl = (bytes: Uint8Array): string => {
    const chunkSize = 0x8000;
    let binary = '';
    for (let index = 0; index < bytes.length; index += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
    }
    return `data:image/svg+xml;base64,${btoa(binary)}`;
};
