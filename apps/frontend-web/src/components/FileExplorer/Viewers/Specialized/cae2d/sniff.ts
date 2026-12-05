// Which files of the CAE / 2D-CAD / board viewer really are its formats. The registry asks this of the head of a
// file whose extension other formats share: `.rst` (reStructuredText), `.sfc` (a Super Famicom ROM), `.dsn`
// (an OrCAD schematic), `.p21` (any STEP file) and a bare `features` file (named by the archive it came from).
// A "no" falls through to the viewer that had the extension before.

import { looksLikeAnsysBinary } from './inspect';

/** Extensions another format uses as well. */
export const CAE2D_SHARED_EXTENSIONS = ['rst', 'sfc', 'p21', 'dsn'] as const;

const head = (bytes: Uint8Array, n = 4096): string => {
    let s = '';
    for (let i = 0; i < Math.min(bytes.length, n); i++) s += String.fromCharCode(bytes[i]);
    return s;
};

export function sniffCae2d(bytes: Uint8Array, filename: string): boolean {
    const name = filename.toLowerCase();
    if (name.endsWith('.rst')) return looksLikeAnsysBinary(bytes);
    if (name.endsWith('.sfc') || name.endsWith('.p21')) {
        const text = head(bytes, 8192);
        return /^\s*ISO-10303-21;/.test(text) && (/SCADEC|ASSOCIATIVE_DRAUGHTING/.test(text) || /\/\*\s*SXF/.test(head(bytes, 65536)));
    }
    if (name.endsWith('.dsn')) return /^\s*\(\s*pcb\b/i.test(head(bytes, 512));
    if (name === 'features') return /^(UNITS=|\$\d+\s|F\s+\d+|[LP]\s+-?[\d.]+\s)/m.test(head(bytes, 8192));
    return true;
}
