import { asciiAt, DocFormatError } from './model';
import { GlyphFontError, MAX_GLYPHS, num, type GlyphFont, type GlyphItem } from './glyphFont';

// Adobe Type 1 fonts (.pfa ASCII, .pfb binary segments). The clear-text part
// gives the names and the font matrix; the private part is eexec-encrypted
// and holds the subroutines and the charstrings, which are run here to
// outlines. Accented glyphs built by `seac` are left empty.

const decrypt = (data: Uint8Array, key: number, skip: number): Uint8Array => {
    let r = key;
    const out = new Uint8Array(Math.max(0, data.length - skip));
    for (let i = 0; i < data.length; i++) {
        const c = data[i];
        const p = c ^ (r >> 8);
        r = ((c + r) * 52845 + 22719) & 0xffff;
        if (i >= skip) out[i - skip] = p;
    }
    return out;
};

const isHex = (c: number): boolean => (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);

/** The clear-text part and the decrypted private part of a font file. */
function split(bytes: Uint8Array): { clear: string; priv: Uint8Array } {
    let clear: Uint8Array;
    let cipher: Uint8Array;
    if (bytes[0] === 0x80) {
        const clearParts: Uint8Array[] = [];
        const binParts: Uint8Array[] = [];
        let p = 0;
        while (p + 6 <= bytes.length && bytes[p] === 0x80 && bytes[p + 1] !== 3) {
            const len = bytes[p + 2] | (bytes[p + 3] << 8) | (bytes[p + 4] << 16) | (bytes[p + 5] * 16777216);
            const seg = bytes.subarray(p + 6, p + 6 + len);
            (bytes[p + 1] === 1 ? (binParts.length ? [] : clearParts) : binParts).push(seg);
            p += 6 + len;
        }
        const join = (parts: Uint8Array[]) => {
            const out = new Uint8Array(parts.reduce((n, a) => n + a.length, 0));
            let o = 0;
            for (const a of parts) {
                out.set(a, o);
                o += a.length;
            }
            return out;
        };
        clear = join(clearParts);
        cipher = join(binParts);
    } else {
        const text = asciiAt(bytes, 0, bytes.length);
        const m = /eexec[ \t]*[\r\n]+/.exec(text);
        if (!m) throw new DocFormatError('No eexec section');
        clear = bytes.subarray(0, m.index + m[0].length);
        const rest = bytes.subarray(m.index + m[0].length);
        let hex = true;
        for (let i = 0; i < 4; i++) if (!isHex(rest[i])) hex = false;
        if (hex) {
            const out: number[] = [];
            let hi = -1;
            for (let i = 0; i < rest.length; i++) {
                const c = rest[i];
                if (!isHex(c)) {
                    if (c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09) continue;
                    break;
                }
                const v = c <= 57 ? c - 48 : (c | 32) - 87;
                if (hi < 0) hi = v;
                else {
                    out.push((hi << 4) | v);
                    hi = -1;
                }
            }
            cipher = Uint8Array.from(out);
        } else cipher = rest;
    }
    return { clear: asciiAt(clear, 0, clear.length), priv: decrypt(cipher, 55665, 4) };
}

interface Private {
    subrs: Map<number, Uint8Array>;
    chars: { name: string; code: Uint8Array }[];
    lenIV: number;
}

function readPrivate(priv: Uint8Array): Private {
    const s = asciiAt(priv, 0, priv.length);
    const lenIV = Number(/\/lenIV\s+(-?\d+)/.exec(s)?.[1] ?? 4);
    const subrs = new Map<number, Uint8Array>();
    const chars: { name: string; code: Uint8Array }[] = [];
    const csAt = s.indexOf('/CharStrings');
    const subAt = s.indexOf('/Subrs');
    const open = (raw: Uint8Array) => (lenIV < 0 ? raw : decrypt(raw, 4330, lenIV));
    if (subAt >= 0) {
        const re = /dup\s+(\d+)\s+(\d+)\s+(?:RD|-\|)\s/g;
        re.lastIndex = subAt;
        let m: RegExpExecArray | null;
        while ((m = re.exec(s)) && (csAt < 0 || m.index < csAt)) {
            const len = Number(m[2]);
            const at = m.index + m[0].length;
            subrs.set(Number(m[1]), open(priv.subarray(at, at + len)));
            re.lastIndex = at + len;
            if (subrs.size > 20000) break;
        }
    }
    if (csAt >= 0) {
        const re = /\/(\S+)\s+(\d+)\s+(?:RD|-\|)\s/g;
        re.lastIndex = csAt + 12;
        let m: RegExpExecArray | null;
        while ((m = re.exec(s)) && chars.length < MAX_GLYPHS) {
            const len = Number(m[2]);
            const at = m.index + m[0].length;
            chars.push({ name: m[1], code: open(priv.subarray(at, at + len)) });
            re.lastIndex = at + len;
        }
    }
    return { subrs, chars, lenIV };
}

/** Runs a charstring; returns the path and the advance width. */
function outline(code: Uint8Array, subrs: Map<number, Uint8Array>): { d: string; width: number } {
    let d = '';
    let x = 0;
    let y = 0;
    let width = 0;
    let stack: number[] = [];
    const ps: number[] = [];
    let flex: { x: number; y: number }[] | null = null;
    let steps = 0;
    let done = false;
    const moveTo = (dx: number, dy: number) => {
        x += dx;
        y += dy;
        if (flex) flex.push({ x, y });
        else d += `M${num(x)} ${num(y)}`;
    };
    const lineTo = (dx: number, dy: number) => {
        x += dx;
        y += dy;
        d += `L${num(x)} ${num(y)}`;
    };
    const curve = (a: number, b: number, c: number, e: number, f: number, g: number) => {
        const x1 = x + a, y1 = y + b, x2 = x1 + c, y2 = y1 + e;
        x = x2 + f;
        y = y2 + g;
        d += `C${num(x1)} ${num(y1)} ${num(x2)} ${num(y2)} ${num(x)} ${num(y)}`;
    };
    const run = (cs: Uint8Array, depth: number) => {
        if (depth > 10) return;
        let i = 0;
        while (i < cs.length && !done && steps++ < 20000) {
            const v = cs[i++];
            if (v >= 32) {
                if (v <= 246) stack.push(v - 139);
                else if (v <= 250) stack.push((v - 247) * 256 + cs[i++] + 108);
                else if (v <= 254) stack.push(-(v - 251) * 256 - cs[i++] - 108);
                else {
                    stack.push(((cs[i] << 24) | (cs[i + 1] << 16) | (cs[i + 2] << 8) | cs[i + 3]) | 0);
                    i += 4;
                }
                continue;
            }
            const a = stack;
            switch (v) {
                case 13: // hsbw
                    x = a[0] ?? 0;
                    y = 0;
                    width = a[1] ?? 0;
                    stack = [];
                    break;
                case 21: moveTo(a[0] ?? 0, a[1] ?? 0); stack = []; break;
                case 22: moveTo(a[0] ?? 0, 0); stack = []; break;
                case 4: moveTo(0, a[0] ?? 0); stack = []; break;
                case 5: lineTo(a[0] ?? 0, a[1] ?? 0); stack = []; break;
                case 6: lineTo(a[0] ?? 0, 0); stack = []; break;
                case 7: lineTo(0, a[0] ?? 0); stack = []; break;
                case 8: curve(a[0] ?? 0, a[1] ?? 0, a[2] ?? 0, a[3] ?? 0, a[4] ?? 0, a[5] ?? 0); stack = []; break;
                case 30: curve(0, a[0] ?? 0, a[1] ?? 0, a[2] ?? 0, a[3] ?? 0, 0); stack = []; break;
                case 31: curve(a[0] ?? 0, 0, a[1] ?? 0, a[2] ?? 0, 0, a[3] ?? 0); stack = []; break;
                case 9: d += 'Z'; stack = []; break;
                case 10: {
                    const n = stack.pop();
                    const sub = n === undefined ? undefined : subrs.get(n);
                    if (sub) run(sub, depth + 1);
                    break;
                }
                case 11: return;
                case 14: done = true; break;
                case 1: case 3: stack = []; break;
                case 12: {
                    const e = cs[i++];
                    if (e === 12) {
                        const bb = stack.pop() ?? 1;
                        const aa = stack.pop() ?? 0;
                        stack.push(bb ? aa / bb : 0);
                    } else if (e === 16) {
                        const n = stack.pop() ?? 0;
                        const count = stack.pop() ?? 0;
                        const args: number[] = [];
                        for (let k = 0; k < count; k++) args.unshift(stack.pop() ?? 0);
                        if (n === 1) flex = [];
                        else if (n === 0 && flex) {
                            const p = flex;
                            flex = null;
                            if (p.length >= 7) {
                                d += `C${num(p[1].x)} ${num(p[1].y)} ${num(p[2].x)} ${num(p[2].y)} ${num(p[3].x)} ${num(p[3].y)}`;
                                d += `C${num(p[4].x)} ${num(p[4].y)} ${num(p[5].x)} ${num(p[5].y)} ${num(p[6].x)} ${num(p[6].y)}`;
                                x = p[6].x;
                                y = p[6].y;
                            }
                            ps.length = 0;
                            ps.push(x, y);
                        } else if (n === 3) ps.push(args[0] ?? 3);
                    } else if (e === 17) stack.push(ps.shift() ?? 0);
                    else if (e === 33) {
                        x = a[0] ?? x;
                        y = a[1] ?? y;
                        stack = [];
                    } else if (e === 6) {
                        done = true;
                    } else if (e === 7) {
                        x = a[0] ?? 0;
                        y = a[1] ?? 0;
                        width = a[2] ?? 0;
                        stack = [];
                    } else stack = [];
                    break;
                }
                default:
                    stack = [];
            }
        }
    };
    run(code, 0);
    return { d, width };
}

export function openType1(bytes: Uint8Array): GlyphFont {
    const { clear, priv } = split(bytes);
    const priv1 = readPrivate(priv);
    if (priv1.chars.length === 0) throw new GlyphFontError('No charstrings');
    const field = (name: string) => new RegExp(`/${name}\\s*\\(([^)]*)\\)`).exec(clear)?.[1] ?? '';
    const nameField = (name: string) => new RegExp(`/${name}\\s*/(\\S+)`).exec(clear)?.[1] ?? '';
    const matrix = /\/FontMatrix\s*\[\s*([-\d.eE+]+)/.exec(clear);
    const scale = matrix ? Number(matrix[1]) : 0.001;
    const em = scale > 0 ? Math.round(1 / scale) : 1000;
    const bbox = /\/FontBBox\s*[{[]\s*([-\d.\s]+)[}\]]/.exec(clear)?.[1].trim().split(/\s+/).map(Number) ?? [];
    const asc = Math.max(bbox[3] || 0, em * 0.8);
    const desc = Math.max(-(bbox[1] || 0), em * 0.2);
    const glyphs: GlyphItem[] = [];
    for (const c of priv1.chars) {
        const o = outline(c.code, priv1.subrs);
        glyphs.push({ label: c.name, d: o.d });
    }
    const info: [string, string][] = [
        ['k.fontName', nameField('FontName')],
        ['k.fullName', field('FullName')],
        ['k.family', field('FamilyName')],
        ['k.weight', field('Weight')],
        ['k.version', field('version')],
        ['k.unitsPerEm', String(em)],
        ['k.glyphs', String(priv1.chars.length)],
    ];
    return {
        format: 'Adobe Type 1',
        info: info.filter((r) => r[1]),
        cell: [-em * 0.05, -asc, em * 1.1, asc + desc],
        flip: true,
        glyphs,
        total: priv1.chars.length,
        notes: ['n.seacEmpty'],
    };
}
