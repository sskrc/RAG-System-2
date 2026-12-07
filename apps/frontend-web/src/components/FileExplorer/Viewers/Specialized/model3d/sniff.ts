// Which files the 3D viewer takes besides its original formats, and the
// extensions it shares with something else (checked on the first bytes).

import { CAE_MESH_SHARED_EXTENSIONS, sniffCaeMesh } from './caeSniff';

const EXTENSIONS = [
    'mqo', 'mqoz', 'x', 'md2', 'md3', 'md5mesh', 'md5anim', 'iqm', 'b3d', 'ms3d', 'off', 'smf', 'msh', 'amf',
    'vtu', 'vtp', 'vti', 'vtr', 'vts', 'vtm', 'pvd', 'gii',
    'pial', 'inflated', 'smoothwm', 'sphere', 'annot', 'curv',
    'cas', 'unv', 'inp', 'bdf',
] as const;

const EXTENSION_SET = new Set<string>(EXTENSIONS);

/** The extensions `ThreeDPreview` hands to the readers of this folder. */
export const isModel3dExtension = (ext: string): boolean => EXTENSION_SET.has(ext.toLowerCase());

/**
 * Extensions another format uses as well: `.amf` is also a tracker module,
 * `.smf` a Standard MIDI file, `.msh` and `.off` and `.x` are in use for
 * other things, `.annot` is also a text table of annotations. The viewer takes the file only when the head is this format's.
 */
export const MODEL3D_SHARED_EXTENSIONS = ['amf', 'msh', 'x', 'off', 'smf', 'annot', 'curv', ...CAE_MESH_SHARED_EXTENSIONS];

const UTF8_BOM = String.fromCharCode(0xef, 0xbb, 0xbf);

const text = (head: Uint8Array, n = 512): string => {
    let s = '';
    for (let i = 0; i < Math.min(head.length, n); i++) s += String.fromCharCode(head[i]);
    return s;
};

export function sniffModel3d(head: Uint8Array, filename: string): boolean {
    const name = filename.toLowerCase();
    if ((CAE_MESH_SHARED_EXTENSIONS as readonly string[]).some((e) => name.endsWith(`.${e}`))) return sniffCaeMesh(head, name);
    if (name.endsWith('.amf')) {
        // the additive-manufacturing XML, plain or zipped (a tracker's AMF starts with its own mark)
        const raw = text(head, 256);
        const t = (raw.startsWith(UTF8_BOM) ? raw.slice(UTF8_BOM.length) : raw).trimStart();
        return t.startsWith('<?xml') || t.startsWith('<amf') || (head[0] === 0x50 && head[1] === 0x4b);
    }
    if (name.endsWith('.msh')) return text(head, 64).startsWith('$MeshFormat');
    if (name.endsWith('.x')) return text(head, 8).startsWith('xof ');
    if (name.endsWith('.off')) return /^(ST)?(C)?(N)?(4)?(n)?OFF\b/.test(text(head, 16));
    // FreeSurfer: a curvature file starts `FF FF FF` (or an old 3 byte count), an annotation with its vertex count, which starts 0 for any brain
    if (name.endsWith('.annot') || name.endsWith('.curv')) return head[0] === 0 || (name.endsWith('.curv') && head[0] === 0xff && head[1] === 0xff && head[2] === 0xff);
    if (name.endsWith('.smf')) {
        if (text(head, 4) === 'MThd') return false;
        const t = text(head, 1024);
        return !t.includes('\0') && /^\s*(v\s|f\s|#|begin\b)/m.test(t);
    }
    return true;
}
