import { isCfb } from '../cfb/cfbReader';

/**
 * Whether the head of a file with one of the extensions other formats share is
 * the preview-bearing format: `.pub` (Publisher is an OLE file; an SSH public
 * key is text), `.max` (3ds Max is OLE; OrCAD's is not), `.mxd` (ArcGIS is OLE),
 * `.fig` (Figma is a zip, or `fig-kiwi` / `fig-jam`; MATLAB's and xfig's are
 * neither).
 */
export function looksLikeEmbeddedThumb(head: Uint8Array, filename: string): boolean {
    const ext = filename.split('.').pop()?.toLowerCase() ?? '';
    if (ext === 'pub' || ext === 'max' || ext === 'mxd') return isCfb(head);
    if (ext === 'fig') {
        if (head.length > 4 && head[0] === 0x50 && head[1] === 0x4b && (head[2] === 3 || head[2] === 5)) return true;
        return head.length >= 8 && new TextDecoder('latin1').decode(head.subarray(0, 4)) === 'fig-';
    }
    return true;
}
