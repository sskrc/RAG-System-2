import { asciiAt, be16, be32, DocFormatError, type DocInfo, type DviPage, type DviRun, type Section } from './model';

// TeX DVI (id 2) and XeTeX XDV (id 7). A DVI file places characters of named
// fonts on pages; it does not carry the fonts or their widths (those are in
// the TFM files), so every glyph is drawn from its code in a serif face, and
// the advance after a character is a cmr10-like width. Positions after the
// first character of a line therefore drift a little. XDV text is glyph ids
// of native fonts and is not decoded: only the preamble and the postamble.

const MAX_PAGES = 40;
const MAX_CHARS_PER_PAGE = 20000;

/** Widths of cmr10 in thousandths of the font size, by ASCII code. */
const WIDTHS: Record<string, number> = {
    a: 500, b: 556, c: 444, d: 556, e: 444, f: 306, g: 500, h: 556, i: 278, j: 306, k: 528, l: 278, m: 833, n: 556, o: 500, p: 556, q: 528,
    r: 392, s: 394, t: 389, u: 556, v: 528, w: 722, x: 528, y: 528, z: 444,
    A: 750, B: 708, C: 722, D: 764, E: 681, F: 653, G: 785, H: 750, I: 361, J: 514, K: 778, L: 625, M: 917, N: 750, O: 778, P: 681, Q: 778,
    R: 736, S: 556, T: 722, U: 750, V: 750, W: 1028, X: 750, Y: 750, Z: 611,
    '.': 278, ',': 278, ';': 278, ':': 278, '!': 278, '?': 472, '(': 389, ')': 389, '[': 278, ']': 278, '-': 333, '/': 500, "'": 278, '`': 278, '"': 500,
};
const LIGATURES: Record<number, string> = { 11: 'ff', 12: 'fi', 13: 'fl', 14: 'ffi', 15: 'ffl' };

interface Font {
    size: number;
    name: string;
}

const charOf = (code: number): { text: string; width: number } => {
    if (LIGATURES[code]) return { text: LIGATURES[code], width: 560 };
    if (code >= 0x2121 && code <= 0x7e7e && (code & 0xff) >= 0x21 && (code & 0xff) <= 0x7e) {
        try {
            const text = new TextDecoder('iso-2022-jp').decode(new Uint8Array([0x1b, 0x24, 0x42, code >> 8, code & 0xff, 0x1b, 0x28, 0x42]));
            if (text) return { text, width: 1000 };
        } catch {
            /* falls through to the code point */
        }
    }
    if (code >= 0x100 && code < 0x110000 && !(code >= 0xd800 && code < 0xe000)) return { text: String.fromCodePoint(code), width: 1000 };
    if (code >= 33 && code < 127) {
        const ch = String.fromCharCode(code);
        return { text: ch, width: WIDTHS[ch] ?? 500 };
    }
    return { text: '', width: 500 };
};

const comment = (b: Uint8Array): string => asciiAt(b, 15, b[14]);

export function openDvi(bytes: Uint8Array): DocInfo {
    if (bytes.length < 20 || bytes[0] !== 247 || (bytes[1] !== 2 && bytes[1] !== 7)) throw new DocFormatError('Not a DVI file');
    const xdv = bytes[1] === 7;
    const num = be32(bytes, 2);
    const den = be32(bytes, 6);
    const mag = be32(bytes, 10);
    const toPx = ((num / den) * (mag / 1000) * 1e-7 * 96) / 0.0254;
    // The postamble: post_post, the pointer to post, the id and 4 to 7 bytes of 223.
    let i = bytes.length - 1;
    while (i > 0 && bytes[i] === 223) i--;
    const post = i >= 5 && bytes[i - 5] === 249 ? be32(bytes, i - 4) : -1;
    let pageCount = 0;
    let maxH = 0;
    let maxW = 0;
    if (post > 0 && post + 29 <= bytes.length && bytes[post] === 248) {
        maxH = be32(bytes, post + 17);
        maxW = be32(bytes, post + 21);
        pageCount = be16(bytes, post + 27);
    }
    const info: [string, string][] = [
        ['k.comment', comment(bytes)],
        ['k.pages', pageCount ? String(pageCount) : '?'],
        ['k.magnification', String(mag)],
        ['k.id', xdv ? 'XDV (7)' : 'DVI (2)'],
    ];
    const sections: Section[] = [{ kind: 'kv', title: 's.document', rows: info }];
    const notes: string[] = ['n.dviApprox'];
    if (xdv) {
        notes.push('n.xdvNative');
        return { format: 'XeTeX XDV', sections, notes };
    }

    const fonts = new Map<number, Font>();
    const pages: DviPage[] = [];
    const stack: number[][] = [];
    let h = 0, v = 0, w = 0, x = 0, y = 0, z = 0;
    let page: DviPage | null = null;
    let run: DviRun | null = null;
    let chars = 0;
    let font: Font | null = null;
    let truncated = false;
    let p = 15 + bytes[14];
    const s32 = (o: number) => be32(bytes, o) | 0;
    const sN = (o: number, n: number): number => {
        let val = bytes[o];
        if (val >= 128 && n < 4) val -= 256;
        for (let k = 1; k < n; k++) val = val * 256 + bytes[o + k];
        if (n === 4) return s32(o);
        return val;
    };
    const uN = (o: number, n: number): number => {
        let val = 0;
        for (let k = 0; k < n; k++) val = val * 256 + bytes[o + k];
        return val;
    };
    const put = (code: number, advance: boolean) => {
        if (!page || !font) return;
        const c = charOf(code);
        if (c.text && chars < MAX_CHARS_PER_PAGE) {
            const px = h * toPx;
            const py = v * toPx;
            if (!run || run.y !== py || run.size !== font.size * toPx) {
                run = { xs: [], y: py, size: font.size * toPx, text: '' };
                page.runs.push(run);
            }
            // A ligature is several characters in one position: repeat the
            // position so the x list stays as long as the text.
            for (let k = 0; k < c.text.length; k++) run.xs.push(px + (k * c.width * font.size * toPx) / 1000 / c.text.length);
            run.text += c.text;
            chars++;
        }
        if (advance) h += Math.round((c.width * font.size) / 1000);
    };
    try {
        while (p < bytes.length) {
            const op = bytes[p];
            if (op < 128) {
                put(op, true);
                p += 1;
            } else if (op >= 128 && op <= 131) {
                const n = op - 127;
                put(uN(p + 1, n), true);
                p += 1 + n;
            } else if (op === 132 || op === 137) {
                const a = s32(p + 1);
                const bw = s32(p + 5);
                if (page && a > 0 && bw > 0 && page.rules.length < 5000) page.rules.push({ x: h * toPx, y: (v - a) * toPx, w: bw * toPx, h: a * toPx });
                if (op === 132) h += bw;
                p += 9;
            } else if (op >= 133 && op <= 136) {
                const n = op - 132;
                put(uN(p + 1, n), false);
                p += 1 + n;
            } else if (op === 138) p += 1;
            else if (op === 139) {
                if (pages.length >= MAX_PAGES) {
                    truncated = true;
                    break;
                }
                page = { runs: [], rules: [] };
                pages.push(page);
                run = null;
                chars = 0;
                h = v = w = x = y = z = 0;
                stack.length = 0;
                p += 45;
            } else if (op === 140) {
                page = null;
                run = null;
                p += 1;
            } else if (op === 141) {
                if (stack.length < 1000) stack.push([h, v, w, x, y, z]);
                p += 1;
            } else if (op === 142) {
                const s = stack.pop();
                if (s) [h, v, w, x, y, z] = s;
                p += 1;
            } else if (op >= 143 && op <= 146) {
                h += sN(p + 1, op - 142);
                p += op - 141;
            } else if (op === 147) {
                h += w;
                p += 1;
            } else if (op >= 148 && op <= 151) {
                w = sN(p + 1, op - 147);
                h += w;
                p += op - 146;
            } else if (op === 152) {
                h += x;
                p += 1;
            } else if (op >= 153 && op <= 156) {
                x = sN(p + 1, op - 152);
                h += x;
                p += op - 151;
            } else if (op >= 157 && op <= 160) {
                v += sN(p + 1, op - 156);
                p += op - 155;
            } else if (op === 161) {
                v += y;
                p += 1;
            } else if (op >= 162 && op <= 165) {
                y = sN(p + 1, op - 161);
                v += y;
                p += op - 160;
            } else if (op === 166) {
                v += z;
                p += 1;
            } else if (op >= 167 && op <= 170) {
                z = sN(p + 1, op - 166);
                v += z;
                p += op - 165;
            } else if (op >= 171 && op <= 234) {
                font = fonts.get(op - 171) ?? null;
                p += 1;
            } else if (op >= 235 && op <= 238) {
                font = fonts.get(uN(p + 1, op - 234)) ?? null;
                p += op - 233;
            } else if (op >= 239 && op <= 242) {
                const n = op - 238;
                p += 1 + n + uN(p + 1, n);
            } else if (op >= 243 && op <= 246) {
                const n = op - 242;
                const k = uN(p + 1, n);
                const q = p + 1 + n;
                const size = be32(bytes, q + 4);
                const a = bytes[q + 12];
                const l = bytes[q + 13];
                fonts.set(k, { size, name: asciiAt(bytes, q + 14, a + l) });
                p = q + 14 + a + l;
            } else if (op === 248 || op === 249) break;
            else throw new DocFormatError(`Unknown opcode ${op}`);
        }
    } catch (e) {
        if (!(e instanceof DocFormatError)) throw e;
        notes.push('n.dviStopped');
    }
    if (truncated) notes.push('n.dviPageLimit');
    const fontRows = [...fonts.entries()].map(([k, f]) => [String(k), f.name, String(Math.round(((f.size * toPx) / 96) * 72.27 * 100) / 100)]);
    const wPx = Math.max(maxW * toPx + 192, 400);
    const hPx = Math.max(maxH * toPx + 192, 400);
    if (pages.length) sections.push({ kind: 'pages', title: 's.pages', width: wPx, height: hPx, pages });
    sections.push({ kind: 'table', title: 's.fonts', columns: ['c.number', 'c.name', 'c.sizePt'], rows: fontRows });
    return { format: 'TeX DVI', sections, notes };
}
