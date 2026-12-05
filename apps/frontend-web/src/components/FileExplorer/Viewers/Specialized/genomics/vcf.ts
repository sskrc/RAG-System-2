// VCF (text) and BCF2 (binary) readers: the header's definitions, the sample
// names, and the variant records (the fixed columns and the INFO string). The
// per-sample genotype columns are not decoded; the sample names are listed.

interface HeaderDef {
    id: string;
    number: string;
    type: string;
    description: string;
}

export interface Variant {
    chrom: string;
    /** 1-based, as VCF writes it. */
    pos: number;
    /** Last reference base (1-based, inclusive). */
    end: number;
    id: string;
    ref: string;
    alt: string;
    qual: number | null;
    filter: string;
    info: string;
}

export interface VcfFile {
    format: 'vcf' | 'bcf';
    version: string;
    meta: [string, string][];
    info: HeaderDef[];
    formats: HeaderDef[];
    filters: HeaderDef[];
    contigs: { id: string; length: number | null }[];
    samples: string[];
    variants: Variant[];
    /** Records seen per chromosome, in order of first appearance (all of them, not only the stored ones). */
    chromCounts: [string, number][];
    totalVariants: number;
    /** Not every record is in `variants` (the storage cap) or the file was cut. */
    cappedVariants: boolean;
    truncated: boolean;
}

export class VcfError extends Error {
    constructor(readonly code: 'NOT_VCF' | 'NOT_BCF' | 'EMPTY' | 'BAD_BCF') { super(code); }
}

const MAX_VARIANTS = 400_000;

const parseAttrs = (body: string): Map<string, string> => {
    const out = new Map<string, string>();
    const re = /([A-Za-z_][\w.]*)=("(?:[^"\\]|\\.)*"|[^,]*)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(body))) out.set(m[1], m[2].replace(/^"|"$/g, ''));
    return out;
};

class Builder {
    meta: [string, string][] = [];
    info: HeaderDef[] = [];
    formats: HeaderDef[] = [];
    filters: HeaderDef[] = [];
    contigs: { id: string; length: number | null }[] = [];
    samples: string[] = [];
    version = '';
    variants: Variant[] = [];
    counts = new Map<string, number>();
    total = 0;
    capped = false;

    headerLine(line: string) {
        if (line.startsWith('##')) {
            const eq = line.indexOf('=');
            if (eq < 0) return;
            const key = line.slice(2, eq);
            const value = line.slice(eq + 1);
            if (key === 'fileformat') this.version = value;
            const structured = value.startsWith('<') && value.endsWith('>');
            if (structured && ['INFO', 'FORMAT', 'FILTER', 'contig', 'ALT'].includes(key)) {
                const a = parseAttrs(value.slice(1, -1));
                const def: HeaderDef = { id: a.get('ID') ?? '', number: a.get('Number') ?? '', type: a.get('Type') ?? '', description: a.get('Description') ?? '' };
                if (key === 'INFO') this.info.push(def);
                else if (key === 'FORMAT') this.formats.push(def);
                else if (key === 'FILTER') this.filters.push(def);
                else if (key === 'contig') {
                    const len = Number(a.get('length'));
                    this.contigs.push({ id: def.id, length: Number.isFinite(len) && a.has('length') ? len : null });
                }
            } else {
                this.meta.push([key, value]);
            }
        } else if (line.startsWith('#CHROM')) {
            this.samples = line.split('\t').slice(9);
        }
    }

    add(v: Variant) {
        this.total++;
        this.counts.set(v.chrom, (this.counts.get(v.chrom) ?? 0) + 1);
        if (this.variants.length < MAX_VARIANTS) this.variants.push(v);
        else this.capped = true;
    }

    done(format: 'vcf' | 'bcf', truncated: boolean): VcfFile {
        return {
            format, version: this.version, meta: this.meta, info: this.info, formats: this.formats, filters: this.filters,
            contigs: this.contigs, samples: this.samples, variants: this.variants, chromCounts: [...this.counts], totalVariants: this.total,
            cappedVariants: this.capped, truncated,
        };
    }
}

/** The alleles' span: the reference length, or the INFO END of a symbolic record. */
const endOf = (pos: number, ref: string, info: string): number => {
    const m = /(?:^|;)END=(\d+)/.exec(info);
    if (m) {
        const e = Number(m[1]);
        if (e >= pos) return e;
    }
    return pos + Math.max(1, ref.length) - 1;
};

export function parseVcfText(text: string, truncated: boolean): VcfFile {
    const b = new Builder();
    let sawHeader = false;
    let start = 0;
    const n = text.length;
    // A cut-off file ends mid-line: drop that last partial line.
    const lastNl = truncated ? text.lastIndexOf('\n') : n;
    const stop = lastNl < 0 ? 0 : lastNl;
    while (start < stop) {
        let nl = text.indexOf('\n', start);
        if (nl < 0 || nl > stop) nl = stop;
        let line = text.slice(start, nl);
        start = nl + 1;
        if (line.endsWith('\r')) line = line.slice(0, -1);
        if (!line) continue;
        if (line[0] === '#') { b.headerLine(line); if (line.startsWith('#CHROM')) sawHeader = true; continue; }
        if (!sawHeader && !b.version) throw new VcfError('NOT_VCF');
        const f = line.split('\t', 9);
        if (f.length < 5) continue;
        const pos = Number(f[1]);
        if (!Number.isFinite(pos)) continue;
        const q = f[5] === undefined || f[5] === '.' ? null : Number(f[5]);
        const info = f[7] ?? '.';
        b.add({ chrom: f[0], pos, end: endOf(pos, f[3], info), id: f[2], ref: f[3], alt: f[4], qual: q !== null && Number.isFinite(q) ? q : null, filter: f[6] ?? '.', info });
    }
    if (!sawHeader && !b.version) throw new VcfError('NOT_VCF');
    return b.done('vcf', truncated);
}

// ───────────────────────── BCF2 ─────────────────────────

/** A cursor over a BCF record. */
class Reader {
    pos = 0;
    constructor(readonly b: Uint8Array, readonly dv: DataView) {}
    u8() { return this.b[this.pos++]; }
}

const FLOAT_MISSING = 0x7f800001;

/** A typed value descriptor: [type, count]. */
function typedHeader(r: Reader): [number, number] {
    const d = r.u8();
    const type = d & 15;
    let count = d >> 4;
    if (count === 15) {
        const [t, c] = typedHeader(r);
        if (c !== 1) throw new VcfError('BAD_BCF');
        count = readInts(r, t, 1)[0];
    }
    return [type, count];
}

function readInts(r: Reader, type: number, count: number): number[] {
    const out: number[] = [];
    for (let i = 0; i < count; i++) {
        if (type === 1) { out.push(r.dv.getInt8(r.pos)); r.pos += 1; }
        else if (type === 2) { out.push(r.dv.getInt16(r.pos, true)); r.pos += 2; }
        else if (type === 3) { out.push(r.dv.getInt32(r.pos, true)); r.pos += 4; }
        else throw new VcfError('BAD_BCF');
    }
    return out;
}

const decoder = new TextDecoder();

/** A typed value as display text; ints and floats join with commas, missing is '.'. */
function readTyped(r: Reader): { text: string; ints?: number[] } {
    const [type, count] = typedHeader(r);
    if (type === 0) return { text: '' };
    if (type === 7) {
        const bytes = r.b.subarray(r.pos, r.pos + count);
        r.pos += count;
        let end = bytes.length;
        while (end > 0 && bytes[end - 1] === 0) end--;
        return { text: decoder.decode(bytes.subarray(0, end)) };
    }
    if (type === 5) {
        const out: string[] = [];
        for (let i = 0; i < count; i++) {
            const bits = r.dv.getUint32(r.pos, true);
            const v = r.dv.getFloat32(r.pos, true);
            r.pos += 4;
            out.push(bits === FLOAT_MISSING ? '.' : Number.isInteger(v) ? String(v) : String(+v.toPrecision(7)));
        }
        return { text: out.join(',') };
    }
    const ints = readInts(r, type, count);
    const missing = type === 1 ? -128 : type === 2 ? -32768 : -2147483648;
    const end = missing + 1;
    return { text: ints.filter(v => v !== end).map(v => (v === missing ? '.' : String(v))).join(','), ints: ints.filter(v => v !== end) };
}

export function parseBcf(bytes: Uint8Array, truncated: boolean): VcfFile {
    if (bytes.length < 9 || bytes[0] !== 0x42 || bytes[1] !== 0x43 || bytes[2] !== 0x46 || bytes[3] !== 2) throw new VcfError('NOT_BCF');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const lText = dv.getUint32(5, true);
    if (9 + lText > bytes.length) throw new VcfError('BAD_BCF');
    let textBytes = bytes.subarray(9, 9 + lText);
    let tl = textBytes.length;
    while (tl > 0 && textBytes[tl - 1] === 0) tl--;
    textBytes = textBytes.subarray(0, tl);
    const header = decoder.decode(textBytes);

    const b = new Builder();
    const contigNames: string[] = [];
    // The string dictionary: PASS is 0, then FILTER / INFO / FORMAT IDs in order of appearance (an explicit IDX= wins).
    const dict: string[] = ['PASS'];
    for (const raw of header.split('\n')) {
        const line = raw.replace(/\r$/, '');
        b.headerLine(line);
        const m = /^##(INFO|FORMAT|FILTER|contig)=<(.*)>$/.exec(line);
        if (!m) continue;
        const a = parseAttrs(m[2]);
        const id = a.get('ID') ?? '';
        if (m[1] === 'contig') {
            const idx = a.has('IDX') ? Number(a.get('IDX')) : contigNames.length;
            contigNames[idx] = id;
        } else if (a.has('IDX')) {
            dict[Number(a.get('IDX'))] = id;
        } else if (!dict.includes(id)) {
            dict.push(id);
        }
    }

    const flagIds = new Set(b.info.filter(d => d.type === 'Flag').map(d => d.id));
    let pos = 9 + lText;
    const refLen = (alleles: string[]) => (alleles[0] ? alleles[0].length : 1);
    while (pos + 8 <= bytes.length) {
        const lShared = dv.getUint32(pos, true);
        const lIndiv = dv.getUint32(pos + 4, true);
        const recEnd = pos + 8 + lShared + lIndiv;
        if (recEnd > bytes.length) { truncated = true; break; }
        try {
            const r = new Reader(bytes, dv);
            r.pos = pos + 8;
            const chromIdx = dv.getInt32(r.pos, true);
            const p0 = dv.getInt32(r.pos + 4, true);
            const rlen = dv.getInt32(r.pos + 8, true);
            const qBits = dv.getUint32(r.pos + 12, true);
            const qual = qBits === FLOAT_MISSING ? null : dv.getFloat32(r.pos + 12, true);
            const nInfo = dv.getUint16(r.pos + 16, true);
            const nAllele = dv.getUint16(r.pos + 18, true);
            r.pos += 24;
            const id = readTyped(r).text;
            const alleles: string[] = [];
            for (let i = 0; i < nAllele; i++) alleles.push(readTyped(r).text);
            const filt = readTyped(r);
            const filter = filt.ints && filt.ints.length ? filt.ints.map(i => dict[i] ?? String(i)).join(';') : filt.text === '' && !filt.ints ? '.' : 'PASS';
            const infoParts: string[] = [];
            for (let i = 0; i < nInfo; i++) {
                const key = readTyped(r).ints?.[0] ?? -1;
                const [type, count] = peekType(r);
                const value = readTyped(r);
                const name = dict[key] ?? String(key);
                infoParts.push(type === 0 || count === 0 || flagIds.has(name) ? name : `${name}=${value.text}`);
            }
            const chrom = contigNames[chromIdx] ?? String(chromIdx);
            const pos1 = p0 + 1;
            b.add({
                chrom, pos: pos1, end: pos1 + Math.max(1, rlen > 0 ? rlen : refLen(alleles)) - 1, id: id || '.', ref: alleles[0] ?? '',
                alt: alleles.length > 1 ? alleles.slice(1).join(',') : '.', qual, filter, info: infoParts.length ? infoParts.join(';') : '.',
            });
        } catch (e) {
            if (e instanceof VcfError) throw e;
            // A short or inconsistent record: skip it, keep the framing.
        }
        pos = recEnd;
    }
    if (pos < bytes.length) truncated = true;
    const file = b.done('bcf', truncated);
    return file;
}

/** The type and count of the value at the cursor, without moving it. */
function peekType(r: Reader): [number, number] {
    const save = r.pos;
    const out = typedHeader(r);
    r.pos = save;
    return out;
}
