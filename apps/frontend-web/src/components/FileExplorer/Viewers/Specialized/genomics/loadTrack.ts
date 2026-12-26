import { fetchHead, openRangeBuffer } from '../../../../../lib/rangeBuffer';
import { inflateGzipLike, isGzipBytes } from './bgzf';
import { parseBed, parseSignalText, type BedFile, type SignalFile, type SignalSpan } from './bed';
import { openBig, type BigFile, type ReadAt } from './bigwig';
import { parseGff, type GffFile } from './gff';
import { parseBcf, parseVcfText, type Variant, type VcfFile } from './vcf';

// Reading a track file: which family it is from the name, how much of it is
// fetched, and the indexes the viewer queries (by chromosome, sorted).

type TrackKind = 'bed' | 'signal' | 'vcf' | 'gff' | 'big';

export const trackKindOf = (filename: string): TrackKind | null => {
    const n = filename.toLowerCase();
    if (n.endsWith('.vcf.gz') || n.endsWith('.bcf')) return 'vcf';
    if (/\.(bigwig|bw|bigbed|bb)$/.test(n)) return 'big';
    if (/\.(bedgraph|wig)$/.test(n)) return 'signal';
    if (/\.bed$/.test(n)) return 'bed';
    if (/\.(gff|gff3|gtf)$/.test(n)) return 'gff';
    return null;
};

export type Loaded =
    | { kind: 'bed'; file: BedFile; raw: string }
    | { kind: 'signal'; file: SignalFile; raw: string; maxLen: Map<string, number> }
    | { kind: 'vcf'; file: VcfFile; byChrom: Map<string, Variant[]>; maxLen: Map<string, number> }
    | { kind: 'gff'; file: GffFile; raw: string }
    | { kind: 'big'; file: BigFile };

/** Bytes of a text track read at most. */
const MAX_TEXT_BYTES = 128 * 1024 * 1024;
/** Compressed bytes of a VCF.gz / BCF read, and the inflated bytes kept. */
const MAX_VCF_COMPRESSED = 48 * 1024 * 1024;
const MAX_VCF_INFLATED = 192 * 1024 * 1024;
const RAW_PREVIEW_CHARS = 256 * 1024;

const decoder = new TextDecoder();

const maxSpanOf = (list: { start: number; end: number }[]): number => {
    let m = 0;
    for (const x of list) if (x.end - x.start > m) m = x.end - x.start;
    return m;
};

/** A small cache over a Range reader: the same R-tree nodes are asked for again and again. */
function cachedReader(slice: (a: number, b: number) => Promise<ArrayBuffer>): ReadAt {
    const cache = new Map<string, Uint8Array>();
    return async (start, end) => {
        const key = `${start}-${end}`;
        const hit = cache.get(key);
        if (hit) return hit;
        const bytes = new Uint8Array(await slice(start, end));
        if (cache.size > 400) cache.delete(cache.keys().next().value as string);
        cache.set(key, bytes);
        return bytes;
    };
}

export async function loadTrack(kind: TrackKind, filename: string, url: string, signal: AbortSignal, onStage?: (stage: 'fetch' | 'parse') => void): Promise<Loaded> {
    const name = filename.toLowerCase();
    if (kind === 'big') {
        const buf = await openRangeBuffer(url, { signal });
        onStage?.('parse');
        const file = await openBig(cachedReader((a, b) => buf.slice(a, b)), buf.byteLength);
        return { kind: 'big', file };
    }
    if (kind === 'vcf') {
        const head = await fetchHead(url, MAX_VCF_COMPRESSED, { signal });
        onStage?.('parse');
        await new Promise(r => setTimeout(r, 0));
        let bytes = head.bytes;
        let truncated = head.truncated;
        if (isGzipBytes(bytes)) {
            const inf = inflateGzipLike(bytes, MAX_VCF_INFLATED);
            bytes = inf.data;
            truncated = truncated || inf.truncated;
        }
        const file = name.endsWith('.bcf') ? parseBcf(bytes, truncated) : parseVcfText(decoder.decode(bytes), truncated);
        const byChrom = new Map<string, Variant[]>();
        for (const v of file.variants) {
            let l = byChrom.get(v.chrom);
            if (!l) byChrom.set(v.chrom, (l = []));
            l.push(v);
        }
        const maxLen = new Map<string, number>();
        for (const [c, l] of byChrom) {
            let sorted = true;
            for (let i = 1; i < l.length; i++) if (l[i].pos < l[i - 1].pos) { sorted = false; break; }
            if (!sorted) l.sort((a, b) => a.pos - b.pos);
            let m = 1;
            for (const v of l) m = Math.max(m, v.end - v.pos + 1);
            maxLen.set(c, m);
        }
        return { kind: 'vcf', file, byChrom, maxLen };
    }
    const head = await fetchHead(url, MAX_TEXT_BYTES, { signal });
    onStage?.('parse');
    await new Promise(r => setTimeout(r, 0));
    const text = decoder.decode(head.bytes);
    const raw = text.slice(0, RAW_PREVIEW_CHARS);
    if (kind === 'bed') return { kind, file: parseBed(text, head.truncated), raw };
    if (kind === 'gff') return { kind, file: parseGff(text, head.truncated, filename), raw };
    const file = parseSignalText(text, head.truncated, name.endsWith('.wig') ? 'wig' : 'bedgraph');
    const maxLen = new Map<string, number>();
    for (const [c, l] of file.chroms) maxLen.set(c, maxSpanOf(l as SignalSpan[]));
    return { kind, file, raw, maxLen };
}
