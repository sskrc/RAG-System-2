// Brush tips: GIMP brushes (.gbr, and .gih, a pipe of them) and Photoshop brush
// sets (.abr: versions 1 and 2 with computed and sampled brushes, version 6 and
// later with the 8BIM `samp` section).

export interface BrushTip {
    name: string;
    width: number;
    height: number;
    /** Ink strength per pixel (255 = full paint) for a one-channel tip. */
    mask?: Uint8Array;
    /** RGBA for a colour tip. */
    rgba?: Uint8Array;
    /** Spacing between dabs, percent of the diameter (0 when the file does not say). */
    spacing: number;
    /** Set for a brush that the file defines by numbers only (an ABR computed brush). */
    computed?: string;
}

export interface BrushSet {
    format: string;
    name: string;
    tips: BrushTip[];
    /** Tips in the file beyond the cap (parsed no further). */
    omitted: number;
    info: [string, string][];
}

/** Tips decoded at most; the rest are counted. */
const MAX_TIPS = 400;
/** A single tip's pixel count at most. */
const MAX_PIXELS = 4 * 1024 * 1024;

const be32 = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const be16 = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1];

const latin1 = (b: Uint8Array, from: number, to: number): string => {
    let s = '';
    for (let i = from; i < Math.min(to, b.length); i++) s += String.fromCharCode(b[i]);
    return s;
};

const utf8 = (b: Uint8Array, from: number, to: number): string => new TextDecoder('utf-8').decode(b.subarray(from, Math.min(to, b.length)));

// ---------------------------------------------------------------- GIMP

interface GbrRead { tip: BrushTip; end: number }

function readGbr(b: Uint8Array, at: number): GbrRead {
    if (at + 20 > b.length) throw new Error('brush header is cut short');
    const headerSize = be32(b, at);
    const version = be32(b, at + 4);
    const width = be32(b, at + 8);
    const height = be32(b, at + 12);
    const bytes = be32(b, at + 16);
    if (version < 1 || version > 3) throw new Error(`unknown GIMP brush version ${version}`);
    if (bytes < 1 || bytes > 4) throw new Error(`unsupported brush depth (${bytes} bytes per pixel)`);
    if (width < 1 || height < 1 || width * height > MAX_PIXELS) throw new Error('brush size is out of range');
    let spacing = 0;
    let nameAt = at + 20;
    if (version >= 2) {
        if (latin1(b, at + 20, at + 24) !== 'GIMP') throw new Error('GIMP brush magic is missing');
        spacing = be32(b, at + 24);
        nameAt = at + 28;
    }
    const nameEnd = at + headerSize;
    let nameStop = nameAt;
    while (nameStop < nameEnd && b[nameStop] !== 0) nameStop++;
    const name = utf8(b, nameAt, nameStop);
    const dataAt = at + headerSize;
    const size = width * height * bytes;
    if (dataAt + size > b.length) throw new Error('brush pixels are cut short');
    const data = b.subarray(dataAt, dataAt + size);
    const tip: BrushTip = { name, width, height, spacing };
    if (bytes === 1) {
        // The brushes GIMP ships store the dab as the bright part (0 outside it).
        tip.mask = data.slice();
    } else if (bytes === 2) {
        const mask = new Uint8Array(width * height);
        for (let i = 0; i < mask.length; i++) mask[i] = Math.round((data[i * 2] * data[i * 2 + 1]) / 255);
        tip.mask = mask;
    } else {
        const rgba = new Uint8Array(width * height * 4);
        for (let i = 0; i < width * height; i++) {
            rgba[i * 4] = data[i * bytes];
            rgba[i * 4 + 1] = data[i * bytes + 1];
            rgba[i * 4 + 2] = data[i * bytes + 2];
            rgba[i * 4 + 3] = bytes === 4 ? data[i * 4 + 3] : 255;
        }
        tip.rgba = rgba;
    }
    return { tip, end: dataAt + size };
}

function parseGbr(b: Uint8Array): BrushSet {
    const { tip } = readGbr(b, 0);
    return {
        format: 'GIMP brush', name: tip.name, tips: [tip], omitted: 0,
        info: [['Size', `${tip.width} × ${tip.height}`], ['Spacing', `${tip.spacing}%`]],
    };
}

function parseGih(b: Uint8Array): BrushSet {
    let p = 0;
    const line = (): string => {
        const s = p;
        while (p < b.length && b[p] !== 0x0a) p++;
        const text = utf8(b, s, p);
        p++;
        return text;
    };
    const name = line();
    const params = line().trim();
    const count = Number.parseInt(params, 10);
    if (!Number.isFinite(count) || count < 1 || count > 100000) throw new Error('GIMP brush pipe: the cell count is missing');
    const tips: BrushTip[] = [];
    for (let i = 0; i < Math.min(count, MAX_TIPS); i++) {
        const r = readGbr(b, p);
        tips.push(r.tip);
        p = r.end;
    }
    const info: [string, string][] = [['Cells', String(count)]];
    for (const part of params.split(/\s+/).slice(1)) {
        const [k, ...v] = part.split(':');
        if (k && v.length) info.push([k, v.join(':')]);
    }
    return { format: 'GIMP brush pipe', name, tips, omitted: Math.max(0, count - tips.length), info };
}

// ---------------------------------------------------------------- Photoshop

/** PackBits, `rows` scanlines whose packed sizes are `counts`. */
function unpackRows(b: Uint8Array, at: number, counts: number[], rowBytes: number): Uint8Array {
    const out = new Uint8Array(rowBytes * counts.length);
    let p = at;
    for (let y = 0; y < counts.length; y++) {
        const end = p + counts[y];
        let o = y * rowBytes;
        const rowEnd = o + rowBytes;
        while (p < end && o < rowEnd) {
            const n = (b[p++] << 24) >> 24;
            if (n >= 0) {
                const len = Math.min(n + 1, rowEnd - o, end - p);
                out.set(b.subarray(p, p + len), o);
                p += n + 1;
                o += len;
            } else if (n !== -128) {
                const len = Math.min(1 - n, rowEnd - o);
                out.fill(b[p++], o, o + len);
                o += len;
            }
        }
        p = end;
    }
    return out;
}

interface Sampled { top: number; left: number; bottom: number; right: number; depth: number; compression: number }

/** One image block: rows of 8- or 16-bit samples, raw or PackBits, to a mask. */
function readSampleImage(b: Uint8Array, at: number, s: Sampled, end: number): { mask: Uint8Array; width: number; height: number } {
    const width = s.right - s.left;
    const height = s.bottom - s.top;
    if (width < 1 || height < 1 || width * height > MAX_PIXELS) throw new Error('brush size is out of range');
    if (s.depth !== 8 && s.depth !== 16) throw new Error(`unsupported brush depth (${s.depth} bits)`);
    const bytesPer = s.depth >> 3;
    const rowBytes = width * bytesPer;
    let raw: Uint8Array;
    if (s.compression === 0) {
        if (at + rowBytes * height > Math.max(end, at)) throw new Error('brush pixels are cut short');
        raw = b.subarray(at, at + rowBytes * height);
    } else if (s.compression === 1) {
        const counts: number[] = [];
        for (let y = 0; y < height; y++) counts.push(be16(b, at + y * 2));
        raw = unpackRows(b, at + height * 2, counts, rowBytes);
    } else throw new Error(`unknown brush compression ${s.compression}`);
    const mask = new Uint8Array(width * height);
    for (let i = 0; i < mask.length; i++) mask[i] = raw[i * bytesPer];
    return { mask, width, height };
}

const pascalString = (b: Uint8Array, at: number): [string, number] => {
    const n = b[at];
    return [latin1(b, at + 1, at + 1 + n), at + 1 + n];
};

/** A wide string: a 4-byte count of UTF-16 units (the last one a NUL) and the units. */
const wideString = (b: Uint8Array, at: number): [string, number] => {
    const n = be32(b, at);
    let s = '';
    for (let i = 0; i < n && at + 4 + i * 2 + 1 < b.length; i++) {
        const c = be16(b, at + 4 + i * 2);
        if (c) s += String.fromCharCode(c);
    }
    return [s, at + 4 + n * 2];
};

function parseAbrV12(b: Uint8Array, version: number): BrushSet {
    const count = be16(b, 2);
    const tips: BrushTip[] = [];
    let p = 4;
    let computed = 0;
    for (let i = 0; i < count && p + 6 <= b.length; i++) {
        const type = be16(b, p);
        const size = be32(b, p + 2);
        const body = p + 6;
        const next = body + size;
        if (next > b.length) break;
        if (tips.length < MAX_TIPS) {
            try {
                if (type === 1) {
                    // Computed: misc(4) spacing(2) [name] diameter roundness hardness angle (2 each).
                    let q = body + 4;
                    const spacing = be16(b, q);
                    q += 2;
                    let name = '';
                    if (version >= 2) [name, q] = wideString(b, q);
                    const diameter = be16(b, q);
                    const hardness = be16(b, q + 2);
                    const roundness = be16(b, q + 4);
                    const angle = be16(b, q + 6);
                    computed++;
                    tips.push({
                        name: name || `Brush ${i + 1}`, width: diameter, height: diameter, spacing,
                        computed: `${diameter} px, ${hardness}% hard, ${roundness}% round, ${angle}°`,
                    });
                } else if (type === 2) {
                    // Sampled: misc(4) spacing(2) [name] antialias(1) bounds(4 × 2) bounds(4 × 4) depth(2) compression(1).
                    let q = body + 4;
                    const spacing = be16(b, q);
                    q += 2;
                    let name = '';
                    if (version >= 2) [name, q] = wideString(b, q);
                    q += 1 + 8;
                    const s: Sampled = {
                        top: be32(b, q), left: be32(b, q + 4), bottom: be32(b, q + 8), right: be32(b, q + 12),
                        depth: be16(b, q + 16), compression: b[q + 18],
                    };
                    const img = readSampleImage(b, q + 19, s, next);
                    tips.push({ name: name || `Brush ${i + 1}`, spacing, ...img });
                }
            } catch {
                // A tip that does not decode is skipped; the count below still reports it.
            }
        }
        p = next;
    }
    const info: [string, string][] = [['Version', String(version)], ['Brushes', String(count)]];
    if (computed > 0) info.push(['Computed brushes', String(computed)]);
    return { format: 'Photoshop brushes', name: '', tips, omitted: Math.max(0, count - tips.length), info };
}

function parseAbrV6(b: Uint8Array): BrushSet {
    const version = be16(b, 0);
    const sub = be16(b, 2);
    let p = 4;
    const tips: BrushTip[] = [];
    let total = 0;
    let names: string[] = [];
    while (p + 12 <= b.length) {
        if (latin1(b, p, p + 4) !== '8BIM') break;
        const key = latin1(b, p + 4, p + 8);
        const len = be32(b, p + 8);
        const bodyStart = p + 12;
        const bodyEnd = Math.min(b.length, bodyStart + len);
        if (key === 'samp') {
            let q = bodyStart;
            while (q + 4 <= bodyEnd) {
                const size = be32(b, q);
                const entryEnd = q + 4 + size;
                total++;
                if (tips.length < MAX_TIPS && entryEnd <= b.length) {
                    try {
                        const [id, afterKey] = pascalString(b, q + 4);
                        const rectAt = afterKey + (sub === 1 ? 10 : 264);
                        const s: Sampled = {
                            top: be32(b, rectAt), left: be32(b, rectAt + 4), bottom: be32(b, rectAt + 8), right: be32(b, rectAt + 12),
                            depth: be16(b, rectAt + 16), compression: b[rectAt + 18],
                        };
                        const img = readSampleImage(b, rectAt + 19, s, entryEnd);
                        tips.push({ name: names[tips.length] ?? id.slice(0, 8), spacing: 0, ...img });
                    } catch {
                        // Skipped, as above.
                    }
                }
                q = entryEnd + ((4 - (entryEnd % 4)) % 4);
            }
        } else if (key === 'desc' && names.length === 0) {
            names = descNames(b, bodyStart, bodyEnd);
        }
        p = bodyEnd + (bodyEnd % 4 === 0 ? 0 : (4 - (bodyEnd % 4)) % 4);
    }
    return {
        format: 'Photoshop brushes', name: '', tips, omitted: Math.max(0, total - tips.length),
        info: [['Version', `${version}.${sub}`], ['Samples', String(total)]],
    };
}

/** The `Nm  ` (name) values of the brush descriptors, in file order: a light scan of the descriptor text. */
function descNames(b: Uint8Array, from: number, to: number): string[] {
    const out: string[] = [];
    // Each name is `TEXT` + a length (units) + UTF-16 text, after the key `Nm  `.
    for (let i = from; i + 12 < to; i++) {
        if (b[i] === 0x4e && b[i + 1] === 0x6d && b[i + 2] === 0x20 && b[i + 3] === 0x20 && latin1(b, i + 4, i + 8) === 'TEXT') {
            const n = be32(b, i + 8);
            if (n > 0 && n < 256 && i + 12 + n * 2 <= to) {
                let s = '';
                for (let k = 0; k < n; k++) {
                    const c = be16(b, i + 12 + k * 2);
                    if (c) s += String.fromCharCode(c);
                }
                out.push(s);
                i += 12 + n * 2 - 1;
            }
        }
    }
    return out;
}

function parseAbr(b: Uint8Array): BrushSet {
    if (b.length < 4) throw new Error('not a Photoshop brush file');
    const version = be16(b, 0);
    if (version === 1 || version === 2) return parseAbrV12(b, version);
    if (version >= 6 && version <= 10) return parseAbrV6(b);
    throw new Error(`unknown Photoshop brush version ${version}`);
}

/** Which of the three readers a name wants. */
export function parseBrushFile(b: Uint8Array, filename: string): BrushSet {
    const ext = filename.toLowerCase().split('.').pop() ?? '';
    if (ext === 'abr') return parseAbr(b);
    if (ext === 'gih') return parseGih(b);
    return parseGbr(b);
}
