// SnapGene `.dna`: a run of packets (type byte, 32-bit big-endian length,
// payload). The format is not published; the layout below is the one
// Biopython's SnapGeneIO reads: packet 0x09 the "SnapGene" header, 0x00 the
// sequence (a flag byte, then ASCII), 0x0a the features (XML), 0x05 the
// primers (XML) and 0x06 the notes (XML).

export interface PlasmidFeature {
    name: string;
    type: string;
    /** 1 forward, -1 reverse, 0 none. */
    strand: -1 | 0 | 1;
    /** 0-based start, end exclusive; `end` may pass the sequence length for a feature across the origin. */
    segments: [number, number][];
    /** As the file gives it (`#rrggbb`), when it does. */
    color: string | null;
    qualifiers: [string, string][];
}

export interface PlasmidPrimer {
    name: string;
    sequence: string;
    sites: { start: number; end: number; strand: -1 | 1 }[];
}

export interface Plasmid {
    sequence: string;
    circular: boolean;
    doubleStranded: boolean;
    features: PlasmidFeature[];
    primers: PlasmidPrimer[];
    description: string;
    gc: number;
    /** Packet type 9: the format's own title and version numbers. */
    version: string;
}

export class PlasmidError extends Error {
    constructor(readonly code: 'notSnapGene' | 'notXdna' | 'noSequence') { super(code); }
}

const MAX_PACKET = 64 * 1024 * 1024;

const unescapeXml = (s: string): string => s.replace(/&(lt|gt|quot|apos|amp|#\d+|#x[0-9a-fA-F]+);/g, (_, e: string) => {
    switch (e) {
        case 'lt': return '<';
        case 'gt': return '>';
        case 'quot': return '"';
        case 'apos': return "'";
        case 'amp': return '&';
        default: return String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
    }
});

const attr = (tag: string, name: string): string | null => {
    const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
    return m ? unescapeXml(m[1]) : null;
};

const ranges = (s: string | null, length: number): [number, number][] => {
    const out: [number, number][] = [];
    for (const part of (s ?? '').split(',')) {
        const m = /^\s*(\d+)\s*-\s*(\d+)\s*$/.exec(part);
        if (!m) continue;
        const a = Number(m[1]) - 1;
        let b = Number(m[2]);
        if (b <= a) b += length;
        out.push([a, b]);
    }
    return out;
};

function parseFeatures(xml: string, length: number): PlasmidFeature[] {
    const out: PlasmidFeature[] = [];
    for (const m of xml.matchAll(/<Feature\b([^>]*)>([\s\S]*?)<\/Feature>/g)) {
        const open = ` ${m[1]}`;
        const body = m[2];
        const segments: [number, number][] = [];
        let color: string | null = null;
        for (const s of body.matchAll(/<Segment\b[^>]*>/g)) {
            segments.push(...ranges(attr(s[0], 'range'), length));
            color ??= attr(s[0], 'color');
        }
        if (segments.length === 0) continue;
        const qualifiers: [string, string][] = [];
        for (const q of body.matchAll(/<Q\b([^>]*)>([\s\S]*?)<\/Q>/g)) {
            const v = /<V\b[^>]*?(?:text|int|predef)="([^"]*)"/.exec(q[2]);
            const name = attr(` ${q[1]}`, 'name');
            if (name && v) qualifiers.push([name, unescapeXml(v[1]).replace(/<[^>]+>/g, '')]);
        }
        const dir = attr(open, 'directionality');
        out.push({
            name: attr(open, 'name') ?? '',
            type: attr(open, 'type') ?? 'misc_feature',
            strand: dir === '1' ? 1 : dir === '2' ? -1 : 0,
            segments, color, qualifiers,
        });
    }
    return out;
}

function parsePrimers(xml: string, length: number): PlasmidPrimer[] {
    const out: PlasmidPrimer[] = [];
    for (const m of xml.matchAll(/<Primer\b([^>]*)>([\s\S]*?)<\/Primer>/g)) {
        const open = ` ${m[1]}`;
        const sites: PlasmidPrimer['sites'] = [];
        for (const s of m[2].matchAll(/<BindingSite\b[^>]*>/g)) {
            const loc = /^(\d+)\s*,\s*(\d+)$/.exec(attr(s[0], 'location') ?? '');
            if (!loc) continue;
            const start = Number(loc[1]);
            let end = Number(loc[2]) + 1;
            if (end <= start) end += length;
            sites.push({ start, end, strand: attr(s[0], 'boundStrand') === '1' ? -1 : 1 });
        }
        out.push({ name: attr(open, 'name') ?? '', sequence: attr(open, 'sequence') ?? '', sites });
    }
    return out;
}

function parseSnapGene(bytes: Uint8Array): Plasmid {
    if (bytes.length < 19 || bytes[0] !== 9) throw new PlasmidError('notSnapGene');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const text = new TextDecoder('utf-8');
    if (dv.getUint32(1) < 14 || text.decode(bytes.subarray(5, 13)) !== 'SnapGene') throw new PlasmidError('notSnapGene');
    let version = '';
    let sequence = '';
    let flags = 0;
    let featuresXml = '';
    let primersXml = '';
    let notesXml = '';
    let p = 0;
    while (p + 5 <= bytes.length) {
        const type = bytes[p];
        const len = dv.getUint32(p + 1);
        const start = p + 5;
        if (len > MAX_PACKET) break;
        const end = Math.min(bytes.length, start + len);
        const data = bytes.subarray(start, end);
        if (type === 9 && data.length >= 14) version = `${dv.getUint16(start + 8)}.${dv.getUint16(start + 10)}.${dv.getUint16(start + 12)}`;
        else if (type === 0 && data.length > 1 && !sequence) {
            flags = data[0];
            sequence = text.decode(data.subarray(1)).replace(/[^A-Za-z*]/g, '');
        } else if (type === 10) featuresXml = text.decode(data);
        else if (type === 5) primersXml = text.decode(data);
        else if (type === 6) notesXml = text.decode(data);
        p = start + len;
    }
    if (!sequence) throw new PlasmidError('noSequence');
    let gc = 0;
    for (let i = 0; i < sequence.length; i++) {
        const c = sequence.charCodeAt(i) | 32;
        if (c === 103 || c === 99) gc++;
    }
    const desc = /<Description>([\s\S]*?)<\/Description>/.exec(notesXml);
    return {
        sequence,
        circular: (flags & 1) !== 0,
        doubleStranded: (flags & 2) !== 0,
        features: parseFeatures(featuresXml, sequence.length),
        primers: parsePrimers(primersXml, sequence.length),
        description: desc ? unescapeXml(unescapeXml(desc[1])).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : '',
        gc: sequence.length ? gc / sequence.length : 0,
        version,
    };
}

// ───────────── Xdna (Serial Cloner) ─────────────
// Layout as Biopython's XdnaIO reads it: a 112-byte big-endian header (version,
// sequence type, topology, sequence length, comment length), the sequence, the
// comment, then Pascal-string overhangs and features.

const hex2 = (n: number) => Math.max(0, Math.min(255, n)).toString(16).padStart(2, '0');

function parseXdna(bytes: Uint8Array): Plasmid {
    if (bytes.length < 112 || bytes[0] !== 0) throw new PlasmidError('notXdna');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const length = dv.getUint32(28);
    const comLength = dv.getUint32(96);
    if (bytes[1] > 4 || length === 0 || 112 + length + comLength > bytes.length) throw new PlasmidError('notXdna');
    const ascii = new TextDecoder('latin1');
    const sequence = ascii.decode(bytes.subarray(112, 112 + length)).replace(/[^A-Za-z*]/g, '');
    const comment = ascii.decode(bytes.subarray(112 + length, 112 + length + comLength));
    let p = 112 + length + comLength;
    const features: PlasmidFeature[] = [];
    try {
        const pstr = (): string => {
            const n = bytes[p++];
            const s = ascii.decode(bytes.subarray(p, p + n));
            p += n;
            return s;
        };
        const overhang = () => { const n = Number.parseInt(pstr(), 10); if (n) p += Math.abs(n); };
        if (p < bytes.length) {
            p++;
            overhang();
            overhang();
            let count = bytes[p++];
            while (count-- > 0 && p < bytes.length) {
                const name = pstr();
                const desc = pstr();
                const type = pstr() || 'misc_feature';
                let start = Number.parseInt(pstr(), 10);
                let end = Number.parseInt(pstr(), 10);
                const forward = bytes[p] !== 0;
                p += 4;
                const rgb = pstr().split(',').map(Number);
                if (!forward) [start, end] = [end, start];
                if (!Number.isFinite(start) || !Number.isFinite(end) || start < 1) continue;
                const qualifiers: [string, string][] = [];
                for (const line of desc.split('\r').filter(Boolean)) {
                    const m = /^([^=]+)="([^"]+)"?$/.exec(line);
                    if (m) qualifiers.push([m[1], m[2]]); else if (!line.includes('"')) qualifiers.push(['note', line]);
                }
                features.push({
                    name, type, strand: forward ? 1 : -1, segments: [[start - 1, end <= start - 1 ? end + sequence.length : end]],
                    color: rgb.length === 3 && rgb.every(Number.isFinite) ? `#${rgb.map(hex2).join('')}` : null, qualifiers,
                });
            }
        }
    } catch { /* a feature list cut short keeps what was read */ }
    let gc = 0;
    for (let i = 0; i < sequence.length; i++) { const c = sequence.charCodeAt(i) | 32; if (c === 103 || c === 99) gc++; }
    return {
        sequence, circular: bytes[2] === 1, doubleStranded: true, features, primers: [], description: comment.trim(),
        gc: sequence.length ? gc / sequence.length : 0, version: '',
    };
}

export const parsePlasmid = (bytes: Uint8Array, filename: string): Plasmid =>
    filename.toLowerCase().endsWith('.xdna') ? parseXdna(bytes) : parseSnapGene(bytes);

/** Content test for `.dna`: only SnapGene's packet header (type 9, length 14, "SnapGene") counts. */
export const looksLikeSnapGeneFile = (head: Uint8Array): boolean =>
    head.length >= 13 && head[0] === 9 && head[1] === 0 && head[2] === 0 && head[3] === 0 && head[4] === 14 &&
    String.fromCharCode(...head.subarray(5, 13)) === 'SnapGene';
