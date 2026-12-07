// JBIG2 (.jb2, .jbig2): the bilevel image format of fax and scanned documents. A file is a header
// (8-byte ID, a flags byte, the page count) and segments. There is no decoder here: the browser's own PDF
// viewer decodes JBIG2, so each page is wrapped, unchanged, as a JBIG2 image in a small PDF (the segments
// of the page, plus the global ones, with the file header and the end-of-page / end-of-file segments
// left out and the page association set to 1, as a PDF's JBIG2Decode filter wants).

import { FormatError } from '../devArtifact/model';

const ID = [0x97, 0x4a, 0x42, 0x32, 0x0d, 0x0a, 0x1a, 0x0a];
const UNKNOWN = 0xffffffff;
const MAX_SEGMENTS = 200_000;
const MAX_PAGES = 200;
const MAX_DIMENSION = 200_000;

export interface Segment {
    number: number;
    type: number;
    page: number;
    refs: number[];
    /** The referred-to numbers as they were written. */
    refBytes: Uint8Array;
    data: Uint8Array;
}

export interface Jbig2Page { number: number; width: number; height: number; xres: number; yres: number }

export interface Jbig2Doc {
    segments: Segment[];
    pages: Jbig2Page[];
    sequential: boolean;
    pdf: Uint8Array;
}

export const SEGMENT_NAMES: Record<number, string> = {
    0: 'symbol dictionary', 4: 'text region (intermediate)', 6: 'text region', 7: 'text region (lossless)', 16: 'pattern dictionary',
    20: 'halftone region (intermediate)', 22: 'halftone region', 23: 'halftone region (lossless)', 36: 'generic region (intermediate)',
    38: 'generic region', 39: 'generic region (lossless)', 40: 'refinement region (intermediate)', 42: 'refinement region',
    43: 'refinement region (lossless)', 48: 'page information', 49: 'end of page', 50: 'end of stripe', 51: 'end of file',
    52: 'profiles', 53: 'tables', 62: 'extension',
};

class Cur {
    p = 0;
    readonly dv: DataView;
    constructor(readonly b: Uint8Array) { this.dv = new DataView(b.buffer, b.byteOffset, b.byteLength); }
    need(n: number): void { if (this.p + n > this.b.length) throw new FormatError('truncated'); }
    u8(): number { this.need(1); return this.b[this.p++]; }
    u32(): number { this.need(4); const v = this.dv.getUint32(this.p); this.p += 4; return v; }
}

interface Header { number: number; type: number; page: number; refs: number[]; refBytes: Uint8Array; length: number }

function readHeader(c: Cur): Header {
    const number = c.u32();
    const flags = c.u8();
    const type = flags & 0x3f;
    const bigPage = (flags & 0x40) !== 0;
    let count = c.u8() >> 5;
    c.p--;
    if (count === 7) {
        count = c.u32() & 0x1fffffff;
        c.p += Math.ceil((count + 1) / 8);
    } else c.p += 1;
    if (count > 5000) throw new FormatError('badSegment');
    const width = number <= 256 ? 1 : number <= 65536 ? 2 : 4;
    const refStart = c.p;
    const refs: number[] = [];
    for (let i = 0; i < count; i++) {
        c.need(width);
        refs.push(width === 1 ? c.u8() : width === 2 ? (c.u8() << 8) | c.u8() : c.u32());
    }
    const refBytes = c.b.slice(refStart, c.p);
    const page = bigPage ? c.u32() : c.u8();
    return { number, type, page, refs, refBytes, length: c.u32() };
}

/** An immediate generic region of unknown length ends with its row count, after a 00 00 (MMR) or FF AC marker. */
function unknownLength(b: Uint8Array, from: number): number {
    const mmr = (b[from + 17] & 1) === 1;
    const m0 = mmr ? 0x00 : 0xff, m1 = mmr ? 0x00 : 0xac;
    for (let i = from + 18; i + 6 <= b.length; i++) if (b[i] === m0 && b[i + 1] === m1) return i + 6 - from;
    throw new FormatError('truncated');
}

function readSegments(b: Uint8Array): { segments: Segment[]; sequential: boolean } {
    if (b.length < 11 || ID.some((v, i) => b[i] !== v)) throw new FormatError('notJbig2');
    const flags = b[8];
    const sequential = (flags & 1) === 1;
    const c = new Cur(b);
    c.p = 9;
    if ((flags & 2) === 0) c.p += 4;
    const headers: Header[] = [];
    const segments: Segment[] = [];
    if (sequential) {
        while (c.p + 11 <= b.length && segments.length < MAX_SEGMENTS) {
            const h = readHeader(c);
            const length = h.length === UNKNOWN ? unknownLength(b, c.p) : h.length;
            c.need(length);
            segments.push({ ...h, data: b.subarray(c.p, c.p + length) });
            c.p += length;
        }
    } else {
        for (;;) {
            if (c.p + 11 > b.length || headers.length >= MAX_SEGMENTS) break;
            const h = readHeader(c);
            headers.push(h);
            if (h.type === 51) break;
        }
        for (const h of headers) {
            const length = h.length === UNKNOWN ? unknownLength(b, c.p) : h.length;
            c.need(length);
            segments.push({ ...h, data: b.subarray(c.p, c.p + length) });
            c.p += length;
        }
    }
    if (segments.length === 0) throw new FormatError('noSegments');
    return { segments, sequential };
}

const be32 = (n: number): number[] => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

/** The segments as an embedded JBIG2 stream: headers rewritten for page 1. */
function embedded(segments: Segment[]): Uint8Array {
    const parts: number[][] = [];
    const bodies: Uint8Array[] = [];
    for (const s of segments) {
        const count = s.refs.length;
        const head = [...be32(s.number), s.type, ...(count <= 4 ? [count << 5] : [(7 << 5) | ((count >>> 24) & 31), (count >>> 16) & 255, (count >>> 8) & 255, count & 255, ...new Array<number>(Math.ceil((count + 1) / 8)).fill(0)]), ...s.refBytes, 1, ...be32(s.data.length)];
        parts.push(head);
        bodies.push(s.data);
    }
    const total = parts.reduce((n, p, i) => n + p.length + bodies[i].length, 0);
    const out = new Uint8Array(total);
    let o = 0;
    parts.forEach((p, i) => { out.set(p, o); o += p.length; out.set(bodies[i], o); o += bodies[i].length; });
    return out;
}

const ascii = (s: string): Uint8Array => new TextEncoder().encode(s);

function buildPdf(pages: Jbig2Page[], globals: Uint8Array | null, streams: Uint8Array[]): Uint8Array {
    const chunks: Uint8Array[] = [];
    const offsets: number[] = [];
    let size = 0;
    const push = (c: Uint8Array) => { chunks.push(c); size += c.length; };
    const text = (s: string) => push(ascii(s));
    const obj = (n: number, build: () => void) => { offsets[n] = size; text(`${n} 0 obj\n`); build(); text('\nendobj\n'); };
    const stream = (dict: string, body: Uint8Array) => { text(`<<${dict}/Length ${body.length}>>\nstream\n`); push(body); text('\nendstream'); };
    const kids = pages.map((_, i) => `${4 + i * 3} 0 R`).join(' ');
    const globalsRef = globals ? 4 + pages.length * 3 : 0;
    text('%PDF-1.5\n');
    obj(1, () => text('<</Type/Catalog/Pages 2 0 R>>'));
    obj(2, () => text(`<</Type/Pages/Kids[${kids}]/Count ${pages.length}>>`));
    obj(3, () => text('<<>>'));
    pages.forEach((p, i) => {
        const n = 4 + i * 3;
        obj(n, () => text(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${p.width} ${p.height}]/Contents ${n + 1} 0 R/Resources<</XObject<</Im0 ${n + 2} 0 R>>>>>>`));
        obj(n + 1, () => stream('', ascii(`q ${p.width} 0 0 ${p.height} 0 0 cm /Im0 Do Q`)));
        obj(n + 2, () => stream(`/Type/XObject/Subtype/Image/Width ${p.width}/Height ${p.height}/ColorSpace/DeviceGray/BitsPerComponent 1/Filter/JBIG2Decode${globals ? `/DecodeParms<</JBIG2Globals ${globalsRef} 0 R>>` : ''}`, streams[i]));
    });
    if (globals) obj(globalsRef, () => stream('', globals));
    const count = (globals ? globalsRef : 3 + pages.length * 3) + 1;
    const xref = size;
    text(`xref\n0 ${count}\n0000000000 65535 f \n`);
    for (let n = 1; n < count; n++) text(`${String(offsets[n] ?? 0).padStart(10, '0')} 00000 n \n`);
    text(`trailer\n<</Size ${count}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`);
    const out = new Uint8Array(size);
    let o = 0;
    for (const c of chunks) { out.set(c, o); o += c.length; }
    return out;
}

export function parseJbig2(bytes: Uint8Array): Jbig2Doc {
    const { segments, sequential } = readSegments(bytes);
    const infos = segments.filter(s => s.type === 48 && s.data.length >= 17);
    const pages: Jbig2Page[] = [];
    for (const s of infos.slice(0, MAX_PAGES)) {
        const dv = new DataView(s.data.buffer, s.data.byteOffset, s.data.byteLength);
        let height = dv.getUint32(4);
        if (height === UNKNOWN) {
            // Striped with no height stated: the last end-of-stripe segment gives the last row.
            const stripes = segments.filter(x => x.type === 50 && x.page === s.page && x.data.length >= 4);
            height = stripes.length ? new DataView(stripes[stripes.length - 1].data.buffer, stripes[stripes.length - 1].data.byteOffset).getUint32(0) + 1 : 0;
        }
        const width = dv.getUint32(0);
        if (width === 0 || height === 0 || Math.max(width, height) > MAX_DIMENSION) continue;
        pages.push({ number: s.page, width, height, xres: dv.getUint32(8), yres: dv.getUint32(12) });
    }
    if (pages.length === 0) throw new FormatError('noPage');
    const keep = (s: Segment) => s.type !== 49 && s.type !== 51;
    const global = segments.filter(s => s.page === 0 && keep(s));
    const streams = pages.map(p => embedded(segments.filter(s => s.page === p.number && keep(s))));
    return { segments, pages, sequential, pdf: buildPdf(pages, global.length ? embedded(global) : null, streams) };
}
