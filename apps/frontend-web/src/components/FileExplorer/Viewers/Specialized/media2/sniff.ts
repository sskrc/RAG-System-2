// Heads that tell the formats of one extension apart (`.gbr` is a Gerber file
// too, `.dcr` is Kodak raw, `.sla` can be an ASCII STL).
// Light: the registry imports it without loading a parser.

const magic = (b: Uint8Array, s: string, at = 0): boolean => {
    if (b.length < at + s.length) return false;
    for (let i = 0; i < s.length; i++) if (b[at + i] !== s.charCodeAt(i)) return false;
    return true;
};

/** GIMP brush: the `GIMP` word at byte 20 of a version 2 header. */
export const looksLikeGimpBrush = (head: Uint8Array): boolean => magic(head, 'GIMP', 20);

/** Adobe Director (`RIFX` big endian, `XFIR` little endian). Kodak `.dcr` is TIFF. */
export const looksLikeDirector = (head: Uint8Array): boolean => magic(head, 'RIFX') || magic(head, 'XFIR');

/** Scribus: `<SCRIBUSUTF8NEW` (or the older `<SCRIBUSUTF8`) in the first bytes. */
export const looksLikeScribus = (head: Uint8Array): boolean => {
    const s = new TextDecoder('latin1').decode(head.subarray(0, 512));
    return /<SCRIBUS(UTF8)?(NEW)?\b/.test(s);
};

/** Computer Graphics Metafile: the binary BEGIN METAFILE element or the clear text `BEGMF`. */
export const looksLikeCgm = (head: Uint8Array): boolean => {
    if (head.length < 4) return false;
    if ((head[0] >> 4) === 0 && (((head[0] << 8 | head[1]) >> 5) & 0x7f) === 1) return true;
    return /^\s*BEGMF\b/i.test(new TextDecoder('latin1').decode(head.subarray(0, 64)));
};
