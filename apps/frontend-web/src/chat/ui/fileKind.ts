// What the chat tells of a file from its name: a picture, or a video. A file
// of a tool's answer that names no kind (`FileRef.kind`) is shown by what its
// name says (`appFileKind`, chatMessages.ts). Nothing else about a file's
// type is the chat's to know: what an app opens a file as is the app's
// (`ChatHost`).

/** The extensions of a picture (what a browser or the server's preview can draw). */
const IMAGE_EXTENSIONS: ReadonlySet<string> = new Set([
    'ani', 'apng', 'arw', 'avif', 'bmp', 'cr2', 'cr3', 'cur', 'dds', 'dng', 'eps', 'exr', 'gif',
    'hdr', 'heic', 'heif', 'hif', 'icns', 'ico', 'j2c', 'j2k', 'jfif', 'jp2', 'jpc', 'jpe', 'jpeg', 'jpg',
    'jxr', 'jxl', 'ktx', 'ktx2', 'nef', 'orf', 'pam', 'pbm', 'pgm', 'png', 'pnm', 'ppm',
    'psb', 'psd', 'raf', 'rw2', 'svg', 'tga', 'tif', 'tiff', 'wdp', 'webp', 'xbm', 'xcf', 'xpm',

    // Camera RAW the server decodes (not `dcr`: that is a Director file as often as a Kodak RAW, and the chat does not read content).
    '3fr', 'erf', 'fff', 'iiq', 'kdc', 'mef', 'mos', 'mrw', 'nrw', 'pef', 'rwl', 'sr2', 'srf', 'srw',
]);

/**
 * The extensions of a video. Not `ts`: that is an MPEG transport stream, and it is as likely a
 * TypeScript source a tool names (the chat does not read a file's content to tell them apart).
 */
const VIDEO_EXTENSIONS: ReadonlySet<string> = new Set([
    '264', '265', '3g2', '3gp', '3gpp', 'amv', 'asf', 'av1', 'avchd', 'avi', 'bik', 'dav',
    'divx', 'dv', 'dvr-ms', 'evo', 'f4v', 'flc', 'fli', 'flv', 'gifv', 'h264', 'h265',
    'hevc', 'm1v', 'm2t', 'm2ts', 'm2v', 'm4v', 'mjpeg', 'mjpg', 'mkv', 'mk3d', 'mov',
    'mp4', 'mpe', 'mpeg', 'mpg', 'mpv', 'mts', 'mxf', 'nut', 'nsv', 'ogm', 'ogv', 'qt',
    'rm', 'rmvb', 'roq', 'smk', 'swf', 'tod', 'trp', 'vob', 'vro', 'webm', 'wm',
    'wmv', 'wtv', 'xvid', 'y4m', 'yuv',
]);

/**
 * The extension of a file's last path segment, lowercased; `''` when it has no
 * dot at all (a file called `png` is not a picture). A leading dot counts:
 * `.png` has the extension `png`.
 */
const extensionOf = (name: string): string => {
    const base = (name.split('/').pop() ?? '').toLowerCase();
    const dot = base.lastIndexOf('.');
    return dot < 0 ? '' : base.slice(dot + 1);
};

export const isImageFile = (name: string): boolean => IMAGE_EXTENSIONS.has(extensionOf(name));

export const isVideoFile = (name: string): boolean => VIDEO_EXTENSIONS.has(extensionOf(name));

/** A size in bytes in the unit it reads best in (`1.5 MB`). */
export const formatSize = (bytes: number): string => {
    if (bytes === 0 || !bytes) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
};
