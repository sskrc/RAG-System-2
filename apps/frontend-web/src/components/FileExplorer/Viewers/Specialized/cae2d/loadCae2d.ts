// Extension -> reader for the 2D / inspection viewer: a drawing (Jw_cad, SXF, ScanNCut, Specctra,
// IPC-2581, ODB++) or an inspection (ANSYS rst, Nastran OP2, ACIS).

import { fetchHead } from '../../../../../lib/rangeBuffer';
import type { Drawing } from './drawModel';
import { parseFcm } from './fcm';
import { inspectAcis, inspectAnsysRst, inspectNastranOp2, type Inspection } from './inspect';
import { parseIpc2581 } from './ipc2581';
import { parseJww } from './jww';
import { parseOdbFeatures } from './odbFeatures';
import { parseDsn } from './specctra';
import { parseSxf } from './sxf';

export type Cae2dResult =
    | { kind: 'drawing'; drawing: Drawing; text: string | null }
    | { kind: 'inspection'; inspection: Inspection };

/** Whole-file reads stop here; the formats with a head-only reader are not bound by it. */
const MAX_FILE_BYTES = 128 * 1024 * 1024;
/** Head of a binary result file: its header and the first tables. */
const HEAD_BYTES = 16 * 1024 * 1024;
/** Raw text kept for the "source" tab. */
const MAX_TEXT_CHARS = 2_000_000;

const extOf = (name: string) => (name.toLowerCase().match(/\.([^.]+)$/)?.[1] ?? '');

const decode = (bytes: Uint8Array) => new TextDecoder('utf-8').decode(bytes);

export async function loadCae2d(url: string, filename: string, signal: AbortSignal): Promise<Cae2dResult> {
    const ext = extOf(filename);
    const base = filename.toLowerCase();
    if (ext === 'rst' || ext === 'op2') {
        const head = await fetchHead(url, HEAD_BYTES, { signal });
        const inspection = ext === 'rst'
            ? inspectAnsysRst(head.bytes, head.totalBytes)
            : inspectNastranOp2(head.bytes, head.truncated);
        return { kind: 'inspection', inspection };
    }
    const all = await fetchHead(url, MAX_FILE_BYTES, { signal });
    if (all.truncated) throw new Error('TOO_LARGE');
    const bytes = all.bytes;
    switch (ext) {
        case 'sat': case 'sab':
            return { kind: 'inspection', inspection: inspectAcis(bytes, filename) };
        case 'jww': case 'jwc':
            return { kind: 'drawing', drawing: parseJww(bytes), text: null };
        case 'fcm':
            return { kind: 'drawing', drawing: parseFcm(bytes), text: null };
        case 'sfc': case 'p21': {
            const text = decode(bytes);
            return { kind: 'drawing', drawing: parseSxf(bytes), text: text.slice(0, MAX_TEXT_CHARS) };
        }
        case 'dsn':
            return { kind: 'drawing', drawing: parseDsn(bytes), text: decode(bytes).slice(0, MAX_TEXT_CHARS) };
        case 'cvg': case 'xml': case 'ipc2581':
            return { kind: 'drawing', drawing: parseIpc2581(bytes), text: decode(bytes).slice(0, MAX_TEXT_CHARS) };
        default:
            if (base === 'features' || ext === 'features') {
                const text = decode(bytes);
                return { kind: 'drawing', drawing: parseOdbFeatures(text), text: text.slice(0, MAX_TEXT_CHARS) };
            }
            throw new Error('UNSUPPORTED');
    }
}
