import { unzlibSync } from 'fflate';
import { TrackParseError, type Feature, type SignalSpan } from './bed';

// bigWig and bigBed (UCSC): a header, optional zoom levels, a B+ tree of
// chromosome names and an R-tree index over compressed blocks of data. Only
// the blocks that overlap the window asked for are read, so a file of any
// size opens in a few Range requests. Either byte order is read (the magic
// tells which).

export type ReadAt = (start: number, end: number) => Promise<Uint8Array>;

const BIGWIG_MAGIC = 0x888ffc26;
const BIGBED_MAGIC = 0x8789f2eb;
const CHROM_TREE_MAGIC = 0x78ca8c91;
const RTREE_MAGIC = 0x2468ace0;

interface ZoomLevel {
    reductionLevel: number;
    dataOffset: number;
    indexOffset: number;
}

export interface BigChrom {
    name: string;
    id: number;
    length: number;
}

interface BigSummary {
    basesCovered: number;
    min: number;
    max: number;
    sum: number;
    sumSquares: number;
}

export interface BigFile {
    kind: 'bigwig' | 'bigbed';
    version: number;
    littleEndian: boolean;
    chroms: BigChrom[];
    zooms: ZoomLevel[];
    fullDataOffset: number;
    fullIndexOffset: number;
    fieldCount: number;
    definedFieldCount: number;
    autoSql: string | null;
    summary: BigSummary | null;
    uncompressBufSize: number;
    byteLength: number;
    readAt: ReadAt;
    /** Chromosome name by id. */
    nameById: Map<number, string>;
}


/** `bw` is also SGI's image extension: the bigWig mark settles it. */
export const looksLikeBigWig = (head: Uint8Array): boolean => bigMagic(head) === 'bigwig';
export const looksLikeBigBed = (head: Uint8Array): boolean => bigMagic(head) === 'bigbed';

function bigMagic(head: Uint8Array): 'bigwig' | 'bigbed' | null {
    if (head.length < 4) return null;
    const dv = new DataView(head.buffer, head.byteOffset, head.byteLength);
    for (const le of [true, false]) {
        const m = dv.getUint32(0, le);
        if (m === BIGWIG_MAGIC) return 'bigwig';
        if (m === BIGBED_MAGIC) return 'bigbed';
    }
    return null;
}

const u64 = (dv: DataView, at: number, le: boolean): number => {
    const lo = dv.getUint32(at + (le ? 0 : 4), le);
    const hi = dv.getUint32(at + (le ? 4 : 0), le);
    return hi * 4294967296 + lo;
};

const text = new TextDecoder();

export async function openBig(readAt: ReadAt, byteLength: number): Promise<BigFile> {
    const head = await readAt(0, 64 + 24 * 10);
    const kind = bigMagic(head);
    if (!kind) throw new TrackParseError('NOT_BIGWIG');
    if (head.length < 64) throw new TrackParseError('BAD_BIGWIG');
    const dv = new DataView(head.buffer, head.byteOffset, head.byteLength);
    const le = dv.getUint32(0, true) === (kind === 'bigwig' ? BIGWIG_MAGIC : BIGBED_MAGIC);
    const version = dv.getUint16(4, le);
    const zoomCount = dv.getUint16(6, le);
    const chromTreeOffset = u64(dv, 8, le);
    const fullDataOffset = u64(dv, 16, le);
    const fullIndexOffset = u64(dv, 24, le);
    const fieldCount = dv.getUint16(32, le);
    const definedFieldCount = dv.getUint16(34, le);
    const autoSqlOffset = u64(dv, 36, le);
    const totalSummaryOffset = u64(dv, 44, le);
    const uncompressBufSize = dv.getUint32(52, le);
    if (zoomCount > 10 || chromTreeOffset >= byteLength || fullIndexOffset >= byteLength) throw new TrackParseError('BAD_BIGWIG');

    const zooms: ZoomLevel[] = [];
    const zh = zoomCount > 0 ? await readAt(64, 64 + 24 * zoomCount) : new Uint8Array(0);
    const zdv = new DataView(zh.buffer, zh.byteOffset, zh.byteLength);
    for (let i = 0; i < zoomCount && (i + 1) * 24 <= zh.length; i++) {
        zooms.push({ reductionLevel: zdv.getUint32(i * 24, le), dataOffset: u64(zdv, i * 24 + 8, le), indexOffset: u64(zdv, i * 24 + 16, le) });
    }
    zooms.sort((a, b) => a.reductionLevel - b.reductionLevel);

    let summary: BigSummary | null = null;
    if (totalSummaryOffset > 0 && totalSummaryOffset + 40 <= byteLength) {
        const s = await readAt(totalSummaryOffset, totalSummaryOffset + 40);
        const sdv = new DataView(s.buffer, s.byteOffset, s.byteLength);
        summary = {
            basesCovered: u64(sdv, 0, le), min: sdv.getFloat64(8, le), max: sdv.getFloat64(16, le),
            sum: sdv.getFloat64(24, le), sumSquares: sdv.getFloat64(32, le),
        };
    }
    let autoSql: string | null = null;
    if (autoSqlOffset > 0 && autoSqlOffset < byteLength) {
        const raw = await readAt(autoSqlOffset, Math.min(byteLength, autoSqlOffset + 8192));
        const nul = raw.indexOf(0);
        autoSql = text.decode(nul >= 0 ? raw.subarray(0, nul) : raw);
    }

    const chroms = await readChromTree(readAt, chromTreeOffset, le, byteLength);
    const nameById = new Map(chroms.map(c => [c.id, c.name]));
    return {
        kind, version, littleEndian: le, chroms, zooms, fullDataOffset, fullIndexOffset, fieldCount, definedFieldCount, autoSql, summary,
        uncompressBufSize, byteLength, readAt, nameById,
    };
}

async function readChromTree(readAt: ReadAt, offset: number, le: boolean, byteLength: number): Promise<BigChrom[]> {
    const h = await readAt(offset, offset + 32);
    if (h.length < 32) throw new TrackParseError('BAD_BIGWIG');
    const dv = new DataView(h.buffer, h.byteOffset, h.byteLength);
    if (dv.getUint32(0, le) !== CHROM_TREE_MAGIC) throw new TrackParseError('BAD_BIGWIG');
    const blockSize = dv.getUint32(4, le);
    const keySize = dv.getUint32(8, le);
    const itemCount = u64(dv, 16, le);
    const out: BigChrom[] = [];
    const MAX_CHROMS = 200_000;
    const visit = async (at: number, depth: number): Promise<void> => {
        if (depth > 12 || out.length >= MAX_CHROMS) return;
        const nodeMax = 4 + Math.max(1, blockSize) * (keySize + 8);
        const raw = await readAt(at, Math.min(byteLength, at + nodeMax));
        const d = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
        if (raw.length < 4) return;
        const isLeaf = d.getUint8(0) === 1;
        const count = d.getUint16(2, le);
        const step = keySize + 8;
        const children: number[] = [];
        for (let i = 0; i < count && 4 + (i + 1) * step <= raw.length; i++) {
            const p = 4 + i * step;
            if (isLeaf) {
                let end = keySize;
                const key = raw.subarray(p, p + keySize);
                const nul = key.indexOf(0);
                if (nul >= 0) end = nul;
                out.push({ name: text.decode(key.subarray(0, end)), id: d.getUint32(p + keySize, le), length: d.getUint32(p + keySize + 4, le) });
            } else {
                children.push(u64(d, p + keySize, le));
            }
        }
        for (const c of children) await visit(c, depth + 1);
    };
    await visit(offset + 32, 0);
    if (itemCount && !out.length) throw new TrackParseError('BAD_BIGWIG');
    out.sort((a, b) => a.id - b.id);
    return out;
}

interface Block { offset: number; size: number }

/** The data blocks of the R-tree at `indexOffset` that overlap chromosome `chromId` [start, end). */
async function findBlocks(file: BigFile, indexOffset: number, chromId: number, start: number, end: number): Promise<Block[]> {
    const { readAt, littleEndian: le } = file;
    const h = await readAt(indexOffset, indexOffset + 48);
    if (h.length < 48) throw new TrackParseError('BAD_BIGWIG');
    const hd = new DataView(h.buffer, h.byteOffset, h.byteLength);
    if (hd.getUint32(0, le) !== RTREE_MAGIC) throw new TrackParseError('BAD_BIGWIG');
    const blockSize = hd.getUint32(4, le);
    const blocks: Block[] = [];
    const overlaps = (sc: number, sb: number, ec: number, eb: number) => {
        // [ (sc, sb), (ec, eb) ] against [ (chromId, start), (chromId, end) ]
        const afterStart = ec > chromId || (ec === chromId && eb > start);
        const beforeEnd = sc < chromId || (sc === chromId && sb < end);
        return afterStart && beforeEnd;
    };
    const MAX_BLOCKS = 4000;
    const visit = async (at: number, depth: number): Promise<void> => {
        if (depth > 16 || blocks.length >= MAX_BLOCKS) return;
        const nodeMax = 4 + Math.max(1, blockSize) * 32;
        const raw = await readAt(at, Math.min(file.byteLength, at + nodeMax));
        if (raw.length < 4) return;
        const d = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
        const isLeaf = d.getUint8(0) === 1;
        const count = d.getUint16(2, le);
        const children: number[] = [];
        for (let i = 0; i < count; i++) {
            const p = 4 + i * (isLeaf ? 32 : 24);
            if (p + (isLeaf ? 32 : 24) > raw.length) break;
            if (!overlaps(d.getUint32(p, le), d.getUint32(p + 4, le), d.getUint32(p + 8, le), d.getUint32(p + 12, le))) continue;
            if (isLeaf) blocks.push({ offset: u64(d, p + 16, le), size: u64(d, p + 24, le) });
            else children.push(u64(d, p + 16, le));
        }
        for (const c of children) await visit(c, depth + 1);
    };
    await visit(indexOffset + 48, 0);
    blocks.sort((a, b) => a.offset - b.offset);
    return blocks;
}

async function readBlock(file: BigFile, b: Block): Promise<Uint8Array> {
    const raw = await file.readAt(b.offset, Math.min(file.byteLength, b.offset + b.size));
    if (file.uncompressBufSize > 0) {
        try { return unzlibSync(raw); } catch { throw new TrackParseError('BAD_BIGWIG'); }
    }
    return raw;
}

/** The zoom level to use for `bpPerPixel`: the coarsest one still at least as fine as a pixel, or none. */
export function chooseZoom(file: BigFile, bpPerPixel: number): ZoomLevel | null {
    let best: ZoomLevel | null = null;
    for (const z of file.zooms) if (z.reductionLevel <= bpPerPixel) best = z;
    return best;
}

const MAX_ITEMS = 400_000;

/** bigWig values over [start, end): raw items, or a zoom summary when `zoom` is given. */
export async function querySignal(file: BigFile, chrom: BigChrom, start: number, end: number, zoom: ZoomLevel | null): Promise<SignalSpan[]> {
    const le = file.littleEndian;
    const blocks = await findBlocks(file, zoom ? zoom.indexOffset : file.fullIndexOffset, chrom.id, start, end);
    const out: SignalSpan[] = [];
    for (const b of blocks) {
        const data = await readBlock(file, b);
        const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
        if (zoom) {
            for (let p = 0; p + 32 <= data.length; p += 32) {
                const cid = dv.getUint32(p, le);
                const s = dv.getUint32(p + 4, le);
                const e = dv.getUint32(p + 8, le);
                const valid = dv.getUint32(p + 12, le);
                if (cid !== chrom.id || e <= start || s >= end || !valid) continue;
                out.push({ start: s, end: e, value: dv.getFloat32(p + 20 + 4, le) / valid, min: dv.getFloat32(p + 16, le), max: dv.getFloat32(p + 20, le) });
            }
        } else {
            if (data.length < 24) continue;
            const cid = dv.getUint32(0, le);
            if (cid !== chrom.id) continue;
            const chromStart = dv.getUint32(4, le);
            const itemStep = dv.getUint32(12, le);
            const itemSpan = dv.getUint32(16, le);
            const type = dv.getUint8(20);
            const count = dv.getUint16(22, le);
            let p = 24;
            for (let i = 0; i < count; i++) {
                let s: number;
                let e: number;
                let v: number;
                if (type === 1) {
                    if (p + 12 > data.length) break;
                    s = dv.getUint32(p, le); e = dv.getUint32(p + 4, le); v = dv.getFloat32(p + 8, le); p += 12;
                } else if (type === 2) {
                    if (p + 8 > data.length) break;
                    s = dv.getUint32(p, le); e = s + itemSpan; v = dv.getFloat32(p + 4, le); p += 8;
                } else if (type === 3) {
                    if (p + 4 > data.length) break;
                    s = chromStart + i * itemStep; e = s + itemSpan; v = dv.getFloat32(p, le); p += 4;
                } else break;
                if (e > start && s < end) out.push({ start: s, end: e, value: v });
            }
        }
        if (out.length > MAX_ITEMS) break;
    }
    out.sort((a, b) => a.start - b.start);
    return out;
}

/** bigBed records over [start, end), as BED features (the columns past the first three go in `extra`, unsplit by the declared fields). */
export async function queryBed(file: BigFile, chrom: BigChrom, start: number, end: number): Promise<Feature[]> {
    const le = file.littleEndian;
    const blocks = await findBlocks(file, file.fullIndexOffset, chrom.id, start, end);
    const out: Feature[] = [];
    for (const b of blocks) {
        const data = await readBlock(file, b);
        const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
        let p = 0;
        while (p + 12 <= data.length) {
            const cid = dv.getUint32(p, le);
            const s = dv.getUint32(p + 4, le);
            const e = dv.getUint32(p + 8, le);
            let q = p + 12;
            while (q < data.length && data[q] !== 0) q++;
            const rest = text.decode(data.subarray(p + 12, q));
            p = q + 1;
            if (cid !== chrom.id || e <= start || s >= end) continue;
            const all = rest ? rest.split('\t') : [];
            const defined = file.definedFieldCount;
            // The first three fields are the coordinates; what follows up to `defined` is name, score, ... and the rest are extras.
            const named = Math.max(0, Math.min(9, defined - 3));
            const f = all.slice(0, named);
            while (f.length < 9) f.push('');
            const extras = all.slice(named);
            const sizes = f[7]?.split(',').filter(Boolean).map(Number);
            const starts = f[8]?.split(',').filter(Boolean).map(Number);
            const blockCount = Number(f[6]);
            let blocksOut: [number, number][] | null = null;
            if (file.definedFieldCount >= 12 && sizes && starts && blockCount > 0 && sizes.length >= blockCount && starts.length >= blockCount) {
                blocksOut = [];
                for (let i = 0; i < Math.min(blockCount, 5000); i++) blocksOut.push([s + starts[i], s + starts[i] + sizes[i]]);
            }
            const score = f[1] !== '' && Number.isFinite(Number(f[1])) ? Number(f[1]) : null;
            const rgb = f[5] && /^\d+,\d+,\d+$/.test(f[5]) && f[5] !== '0,0,0' ? `rgb(${f[5].split(',').join(', ')})` : null;
            out.push({
                start: s, end: e, name: f[0] ?? '', score, strand: f[2] === '+' || f[2] === '-' ? f[2] : '.',
                thickStart: f[3] ? Number(f[3]) : s, thickEnd: f[4] ? Number(f[4]) : e, rgb, blocks: blocksOut,
                extra: extras,
            });
            if (out.length > MAX_ITEMS) return out;
        }
    }
    out.sort((a, b) => a.start - b.start);
    return out;
}
