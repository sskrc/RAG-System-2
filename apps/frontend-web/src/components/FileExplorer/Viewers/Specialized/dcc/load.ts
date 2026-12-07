import { fetchHead, openRangeBuffer } from '../../../../../lib/rangeBuffer';
import { DccError, MAX_DCC_BYTES, type DccDoc } from './types';

// Which reader a file name takes, and how its bytes are fetched: whole for
// most, by range for the Alembic archive (a cache can be gigabytes), and the
// head only for a `.bgeo` too big to decode.

export type DccKind = 'blend' | 'usda' | 'abc' | 'ma' | 'mb' | 'hip' | 'bgeo' | 'lwo' | 'lws' | 'mtlx' | 'sbs' | 'model3' | 'motion3';

const BY_EXTENSION: Record<string, DccKind> = {
    blend: 'blend', usda: 'usda', usd: 'usda', usdc: 'usda', abc: 'abc', ma: 'ma', mb: 'mb', hip: 'hip', hiplc: 'hip', hipnc: 'hip', bgeo: 'bgeo',
    lwo: 'lwo', lws: 'lws', mtlx: 'mtlx', sbs: 'sbs',
};

export function dccKindOf(filename: string): DccKind | null {
    const name = filename.toLowerCase();
    if (name.endsWith('.model3.json')) return 'model3';
    if (name.endsWith('.motion3.json')) return 'motion3';
    return BY_EXTENSION[name.slice(name.lastIndexOf('.') + 1)] ?? null;
}

/** The bytes of the head of a big `.bgeo` that are decoded (the counts and the info come first). */
const BGEO_HEAD_BYTES = 4 * 1024 * 1024;

export async function loadDcc(kind: DccKind, url: string, signal: AbortSignal): Promise<DccDoc> {
    if (kind === 'abc') {
        const { parseAlembic } = await import('./alembic');
        return parseAlembic(await openRangeBuffer(url, { signal }));
    }
    if (kind === 'bgeo') {
        const { BGEO_WHOLE_LIMIT, parseBgeo } = await import('./bgeo');
        const head = await fetchHead(url, BGEO_WHOLE_LIMIT, { signal });
        return head.truncated ? parseBgeo(head.bytes.subarray(0, BGEO_HEAD_BYTES), false) : parseBgeo(head.bytes, true);
    }
    const read = await fetchHead(url, MAX_DCC_BYTES, { signal });
    if (read.truncated) throw new DccError('The file is too large to preview');
    const bytes = read.bytes;
    switch (kind) {
        case 'blend': return (await import('./blend')).parseBlend(bytes);
        // `.usd` is the text form or the crate: the head says which
        case 'usda': return bytes[0] === 0x50 && bytes[1] === 0x58 ? (await import('./usdc')).parseUsdc(bytes) : (await import('./usd')).parseUsda(bytes);
        case 'ma': return (await import('./maya')).parseMayaAscii(bytes);
        case 'mb': return (await import('./maya')).parseMayaBinary(bytes);
        case 'hip': return (await import('./hip')).parseHip(bytes);
        case 'lwo': return (await import('./lightwave')).parseLwo(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
        case 'lws': return (await import('./lightwave')).parseLws(bytes);
        case 'mtlx': return (await import('./materialx')).parseMaterialX(bytes);
        case 'sbs': return (await import('./substance')).parseSubstance(bytes);
        case 'model3': return (await import('./live2d')).parseLive2dModel(bytes);
        case 'motion3': return (await import('./live2d')).parseLive2dMotion(bytes);
        default: throw new DccError('Unsupported format');
    }
}
