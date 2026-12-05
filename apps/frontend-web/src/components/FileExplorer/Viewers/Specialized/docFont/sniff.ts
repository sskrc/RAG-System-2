import { isBdf, isPcf, isWinFnt } from './bitmapFonts';
import { palmKind } from './ebook';
import { isOneNote } from './onenote';
import { asciiAt } from './model';

// The extensions of this family that other formats share, decided on the head
// of the file: `.pdb` (molecules, Visual C++ debug symbols), `.bdf` (EDF
// biosignals, Nastran), `.hlp` (plain-text help), `.fnt`, `.one`, `.lit`,
// `.dvi`.

/** The extensions `sniffDocFormat` decides. */
export const DOC_FORMAT_SHARED_EXTENSIONS = ['pdb', 'prc', 'hlp', 'one', 'lit', 'dvi'];

/** The extensions `sniffGlyphFont` decides. */
export const GLYPH_FONT_SHARED_EXTENSIONS = ['bdf', 'fnt', 'pfa', 'pfb', 'afm', 'sfd', 'glyphs', 'pcf'];

export function sniffDocFormat(head: Uint8Array, filename: string): boolean {
    const name = filename.toLowerCase();
    if (name.endsWith('.pdb') || name.endsWith('.prc')) return palmKind(head) !== null;
    if (name.endsWith('.hlp')) return head.length > 4 && head[0] === 0x3f && head[1] === 0x5f && head[2] === 0x03 && head[3] === 0x00;
    if (name.endsWith('.one')) return isOneNote(head);
    if (name.endsWith('.lit')) return asciiAt(head, 0, 8) === 'ITOLITLS';
    if (name.endsWith('.dvi')) return head[0] === 247 && head[1] === 2;
    return true;
}

export function sniffGlyphFont(head: Uint8Array, filename: string): boolean {
    const name = filename.toLowerCase();
    const text = asciiAt(head, 0, 4096);
    if (name.endsWith('.bdf')) return isBdf(head);
    if (name.endsWith('.pcf')) return isPcf(head);
    if (name.endsWith('.fnt')) return isWinFnt(head);
    if (name.endsWith('.pfb')) return head[0] === 0x80 && head[1] === 1;
    if (name.endsWith('.pfa')) return /^%!(PS-AdobeFont|FontType1|PS-Adobe-3\.0 Resource-Font)/.test(text);
    if (name.endsWith('.afm')) return /^StartFontMetrics/m.test(text);
    if (name.endsWith('.sfd')) return /^SplineFontDB:/.test(text);
    if (name.endsWith('.glyphs')) return /^\s*\{/.test(text) && /(\.appVersion|familyName|glyphs\s*=)/.test(text);
    return true;
}
