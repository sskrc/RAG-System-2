import { asciiAt, decodeText, fieldText, u16, u32 } from './model';
import { bitmapPath, codeLabel, GlyphFontError, MAX_GLYPHS, type GlyphFont, type GlyphItem } from './glyphFont';

// Bitmap fonts: X11 BDF (text) and PCF (binary), and Windows .fnt (the FNT
// resource of a raster font, version 2 and 3).

export const isBdf = (head: Uint8Array): boolean => asciiAt(head, 0, 9) === 'STARTFONT';

export function openBdf(bytes: Uint8Array): GlyphFont {
    const lines = decodeText(bytes, 'latin1').split(/\r?\n/);
    const props = new Map<string, string>();
    let fbb = [8, 16, 0, -2];
    const glyphs: GlyphItem[] = [];
    let total = 0;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const sp = line.indexOf(' ');
        const key = sp < 0 ? line : line.slice(0, sp);
        const rest = sp < 0 ? '' : line.slice(sp + 1).trim();
        if (key === 'FONTBOUNDINGBOX') fbb = rest.split(/\s+/).map(Number);
        else if (key === 'CHARS') total = Number(rest) || 0;
        else if (key === 'STARTCHAR') {
            let enc = -1;
            let bbx = [0, 0, 0, 0];
            let j = i + 1;
            for (; j < lines.length && lines[j] !== 'ENDCHAR'; j++) {
                const l = lines[j];
                if (l.startsWith('ENCODING ')) enc = Number(l.split(/\s+/)[1]);
                else if (l.startsWith('BBX ')) bbx = l.split(/\s+/).slice(1).map(Number);
                else if (l === 'BITMAP') break;
            }
            const [w, h, xo, yo] = bbx;
            const rows: number[][] = [];
            for (j++; j < lines.length && lines[j] !== 'ENDCHAR' && rows.length < h; j++) {
                const hex = lines[j].trim();
                const row: number[] = [];
                for (let k = 0; k < hex.length; k += 2) row.push(parseInt(hex.slice(k, k + 2).padEnd(2, '0'), 16) || 0);
                rows.push(row);
            }
            if (glyphs.length < MAX_GLYPHS && w > 0 && h > 0 && w < 512 && h < 512) {
                glyphs.push({
                    label: enc >= 0 ? codeLabel(enc) : line.slice(10),
                    d: bitmapPath(w, h, xo, -(yo + h), (x, y) => (((rows[y]?.[x >> 3] ?? 0) >> (7 - (x & 7))) & 1) === 1),
                });
            }
            i = j;
        } else if (!glyphs.length && /^[A-Z_]+$/.test(key) && rest) props.set(key, rest.replace(/^"|"$/g, ''));
    }
    if (!glyphs.length) throw new GlyphFontError('No glyphs');
    const info: [string, string][] = [
        ['k.fontName', props.get('FONT') ?? ''],
        ['k.family', props.get('FAMILY_NAME') ?? ''],
        ['k.foundry', props.get('FOUNDRY') ?? ''],
        ['k.pointSize', props.get('POINT_SIZE') ? String(Number(props.get('POINT_SIZE')) / 10) : ''],
        ['k.boundingBox', fbb.join(' ')],
        ['k.glyphs', String(total || glyphs.length)],
    ];
    const [fw, fh, fx, fy] = fbb;
    return { format: 'BDF', info: info.filter((r) => r[1]), cell: [Math.min(fx, 0), -(fh + fy), Math.max(fw, 1), Math.max(fh, 1)], flip: false, glyphs, total: total || glyphs.length, notes: [] };
}

export const isPcf = (head: Uint8Array): boolean => head[0] === 1 && asciiAt(head, 1, 3) === 'fcp';

interface Toc {
    type: number;
    format: number;
    size: number;
    offset: number;
}

export function openPcf(bytes: Uint8Array): GlyphFont {
    if (!isPcf(bytes)) throw new GlyphFontError('Not a PCF font');
    const count = u32(bytes, 4);
    const toc: Toc[] = [];
    for (let i = 0; i < Math.min(count, 32); i++) toc.push({ type: u32(bytes, 8 + i * 16), format: u32(bytes, 12 + i * 16), size: u32(bytes, 16 + i * 16), offset: u32(bytes, 20 + i * 16) });
    const table = (type: number) => toc.find((t) => t.type === type);
    // Every table starts with its own format word, and that word says the byte order of what follows.
    const reader = (t: Toc) => {
        const msb = (u32(bytes, t.offset) & 4) !== 0;
        const r16 = (o: number) => (msb ? (bytes[o] << 8) | bytes[o + 1] : bytes[o] | (bytes[o + 1] << 8));
        const r32 = (o: number) => (msb ? ((bytes[o] << 24) | (bytes[o + 1] << 16) | (bytes[o + 2] << 8) | bytes[o + 3]) >>> 0 : u32(bytes, o));
        const s16 = (o: number) => (r16(o) << 16) >> 16;
        return { msb, r16, r32, s16, format: u32(bytes, t.offset) };
    };
    const bm = table(8);
    const mt = table(4);
    if (!bm || !mt) throw new GlyphFontError('No bitmaps');
    const br = reader(bm);
    const nGlyphs = br.r32(bm.offset + 4);
    if (nGlyphs > 70000) throw new GlyphFontError('Too many glyphs');
    const pad = 1 << (br.format & 3);
    const unit = 1 << ((br.format >> 4) & 3);
    const bitMsb = (br.format & 8) !== 0;
    const offsetsAt = bm.offset + 8;
    const dataAt = offsetsAt + nGlyphs * 4 + 16;
    const mr = reader(mt);
    const metrics: { l: number; r: number; asc: number; desc: number; w: number }[] = [];
    if (mr.format & 0x100) {
        const n = mr.r16(mt.offset + 4);
        for (let i = 0; i < n; i++) {
            const o = mt.offset + 6 + i * 5;
            metrics.push({ l: bytes[o] - 128, r: bytes[o + 1] - 128, w: bytes[o + 2] - 128, asc: bytes[o + 3] - 128, desc: bytes[o + 4] - 128 });
        }
    } else {
        const n = mr.r32(mt.offset + 4);
        for (let i = 0; i < Math.min(n, 70000); i++) {
            const o = mt.offset + 8 + i * 12;
            metrics.push({ l: mr.s16(o), r: mr.s16(o + 2), w: mr.s16(o + 4), asc: mr.s16(o + 6), desc: mr.s16(o + 8) });
        }
    }
    const enc = table(32);
    const codeOf = new Map<number, number>();
    if (enc) {
        const er = reader(enc);
        const minB2 = er.s16(enc.offset + 4);
        const maxB2 = er.s16(enc.offset + 6);
        const minB1 = er.s16(enc.offset + 8);
        const maxB1 = er.s16(enc.offset + 10);
        const width = maxB2 - minB2 + 1;
        const n = Math.min(width * (maxB1 - minB1 + 1), 70000);
        for (let i = 0; i < n; i++) {
            const g = er.r16(enc.offset + 14 + i * 2);
            if (g !== 0xffff && !codeOf.has(g)) codeOf.set(g, (minB1 + Math.floor(i / width)) * 256 + minB2 + (i % width));
        }
    }
    const glyphs: GlyphItem[] = [];
    let top = 0;
    let bottom = 0;
    let maxW = 1;
    let minL = 0;
    for (let g = 0; g < Math.min(nGlyphs, metrics.length, MAX_GLYPHS); g++) {
        const m = metrics[g];
        const w = m.r - m.l;
        const h = m.asc + m.desc;
        if (w <= 0 || h <= 0 || w > 512 || h > 512) continue;
        const rowBytes = Math.ceil(w / (8 * pad)) * pad;
        const at = dataAt + br.r32(offsetsAt + g * 4);
        const on = (x: number, y: number): boolean => {
            // The row is a run of scan units; the byte order of the unit and the bit order decide where pixel x sits.
            const unitAt = at + y * rowBytes + Math.floor(x / (unit * 8)) * unit;
            let word = 0;
            for (let k = 0; k < unit; k++) {
                const byte = bytes[unitAt + (br.msb ? k : unit - 1 - k)] ?? 0;
                word = word * 256 + byte;
            }
            const bit = x % (unit * 8);
            return Math.floor(word / 2 ** (bitMsb ? unit * 8 - 1 - bit : bit)) % 2 === 1;
        };
        top = Math.max(top, m.asc);
        bottom = Math.max(bottom, m.desc);
        maxW = Math.max(maxW, m.r);
        minL = Math.min(minL, m.l);
        const code = codeOf.get(g);
        glyphs.push({ label: code !== undefined ? codeLabel(code) : `#${g}`, d: bitmapPath(w, h, m.l, -m.asc, on) });
    }
    if (!glyphs.length) throw new GlyphFontError('No glyphs');
    const info: [string, string][] = [['k.glyphs', String(nGlyphs)]];
    const props = table(1);
    if (props) {
        const pr = reader(props);
        const n = pr.r32(props.offset + 4);
        const entries = props.offset + 8;
        const stringsAt = entries + n * 9 + ((4 - ((n * 9) & 3)) & 3) + 4;
        const wanted = ['FOUNDRY', 'FAMILY_NAME', 'WEIGHT_NAME', 'SLANT', 'POINT_SIZE', 'PIXEL_SIZE', 'RESOLUTION_X', 'CHARSET_REGISTRY', 'FONT'];
        for (let i = 0; i < Math.min(n, 400); i++) {
            const o = entries + i * 9;
            const name = fieldText(bytes, stringsAt + pr.r32(o), 64);
            if (!wanted.includes(name)) continue;
            const isStr = bytes[o + 4] === 1;
            const value = isStr ? fieldText(bytes, stringsAt + pr.r32(o + 5), 256) : String(pr.r32(o + 5) | 0);
            info.push([name === 'FONT' ? 'k.fontName' : name === 'FAMILY_NAME' ? 'k.family' : name === 'FOUNDRY' ? 'k.foundry' : name === 'POINT_SIZE' ? 'k.pointSize' : name === 'PIXEL_SIZE' ? 'k.pixelSize' : name === 'WEIGHT_NAME' ? 'k.weight' : name === 'SLANT' ? 'k.slant' : name === 'RESOLUTION_X' ? 'k.resolution' : 'k.charset', name === 'POINT_SIZE' && !isStr ? String(Number(value) / 10) : value]);
        }
    }
    return { format: 'PCF', info, cell: [minL, -top, Math.max(maxW - minL, 1), Math.max(top + bottom, 1)], flip: false, glyphs, total: nGlyphs, notes: [] };
}

/** A Windows font resource: version 0x200 or 0x300, a size field and a plausible character range. */
export function isWinFnt(head: Uint8Array): boolean {
    if (head.length < 118) return false;
    const v = u16(head, 0);
    const size = u32(head, 2);
    return (v === 0x200 || v === 0x300) && size >= 118 && size < 0x4000000 && head[95] <= head[96] && u16(head, 88) > 0 && u16(head, 88) < 512;
}

export function openWinFnt(bytes: Uint8Array): GlyphFont {
    if (!isWinFnt(bytes)) throw new GlyphFontError('Not a Windows font resource');
    const version = u16(bytes, 0);
    const height = u16(bytes, 88);
    const ascent = u16(bytes, 74);
    const first = bytes[95];
    const last = bytes[96];
    const maxWidth = u16(bytes, 93);
    const tableAt = version === 0x300 ? 148 : 118;
    const entry = version === 0x300 ? 6 : 4;
    const glyphs: GlyphItem[] = [];
    for (let c = first; c <= last && glyphs.length < MAX_GLYPHS; c++) {
        const e = tableAt + (c - first) * entry;
        if (e + entry > bytes.length) break;
        const w = u16(bytes, e);
        const off = entry === 6 ? u32(bytes, e + 2) : u16(bytes, e + 2);
        if (w === 0 || w > 512) continue;
        const colBytes = Math.ceil(w / 8);
        glyphs.push({
            label: codeLabel(c),
            d: bitmapPath(w, height, 0, -ascent, (x, y) => off + colBytes * height <= bytes.length && (((bytes[off + (x >> 3) * height + y] ?? 0) >> (7 - (x & 7))) & 1) === 1),
        });
    }
    if (!glyphs.length) throw new GlyphFontError('No glyphs');
    const face = u32(bytes, 105);
    const info: [string, string][] = [
        ['k.copyright', fieldText(bytes, 6, 60)],
        ['k.fontName', face > 0 && face < bytes.length ? fieldText(bytes, face, 64) : ''],
        ['k.version', version === 0x300 ? '3.0' : '2.0'],
        ['k.pointSize', String(u16(bytes, 68))],
        ['k.pixelSize', `${u16(bytes, 86) || maxWidth} x ${height}`],
        ['k.weight', String(u16(bytes, 83) | 0)],
        ['k.glyphs', String(last - first + 1)],
    ];
    return { format: 'Windows FNT', info: info.filter((r) => r[1]), cell: [0, -ascent, Math.max(maxWidth, 1), height], flip: false, glyphs, total: last - first + 1, notes: [] };
}
