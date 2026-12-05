// Whether a file with a shared extension is a finite-element mesh: `.bdf` is also a BioSemi EDF recording and
// a BDF bitmap font, `.inp`, `.unv` and `.cas` are used by other tools. Only the first bytes are looked at.

const head = (bytes: Uint8Array, n = 8192): string => {
    let s = '';
    for (let i = 0; i < Math.min(bytes.length, n); i++) s += String.fromCharCode(bytes[i]);
    return s;
};

export const CAE_MESH_SHARED_EXTENSIONS = ['cas', 'unv', 'inp', 'bdf'] as const;

const NASTRAN_CARD = /^(GRID\*?|CQUAD4|CTRIA3|CTETRA|CHEXA|CPENTA|CBAR|CBEAM|CROD|BEGIN\s+BULK|CEND|MAT1|PSHELL|PSOLID|PARAM|SOL\s+\d+|ENDDATA|INCLUDE|SUBCASE)\b/im;

export function sniffCaeMesh(bytes: Uint8Array, filename: string): boolean {
    const name = filename.toLowerCase();
    const text = head(bytes);
    if (text.includes('\0')) return false;
    if (name.endsWith('.bdf')) {
        // a BioSemi file starts with its version "0       "; a bitmap font with STARTFONT
        if (text.startsWith('0       ') || text.startsWith('ÿBIOSEMI') || /^\s*STARTFONT\b/.test(text)) return false;
        return NASTRAN_CARD.test(text);
    }
    if (name.endsWith('.inp')) return /^\*(heading|node|element|part|assembly|material|step|preprint|include)\b/im.test(text);
    if (name.endsWith('.unv')) return /^\s*-1\s*\r?\n\s*\d+\s*\r?\n/.test(text);
    if (name.endsWith('.cas')) return /^\s*\(\s*\d+\s/.test(text);
    return true;
}
