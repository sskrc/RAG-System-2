import { gunzipSync } from 'fflate';
import { FormatError, decodeText, isGzip, type DocModel } from './model';
import { parseSbom } from './sbom';
import { parseSourceMap } from './sourceMap';
import { parseGraphql, parseOpenApiLike } from './apiSchema';
import { parseTfstate } from './tfstate';
import { parseEvtx } from './evtx';
import { parseGcda } from './gcda';
import { parseGcno } from './gcno';
import { parseEvt } from './evt';
import { parseTfplan } from './tfplan';
import { parseBytecode } from './bytecode';
import { parseHeapSnapshot } from './heapSnapshot';

/** Bytes read at most; a heap snapshot or an event log larger than this is shown from its head only where that works, else refused. */
export const MAX_ARTIFACT_BYTES = 64 * 1024 * 1024;

/** Pick the reader by the file name. */
export function parseDevArtifact(bytes: Uint8Array, filename: string, truncated: boolean): DocModel {
    const name = filename.toLowerCase();
    if (name.endsWith('.evtx')) return parseEvtx(bytes);
    if (name.endsWith('.evt')) return parseEvt(bytes);
    if (name.endsWith('.tfplan')) return parseTfplan(bytes);
    if (name.endsWith('.gcda')) return parseGcda(bytes);
    if (name.endsWith('.gcno')) return parseGcno(bytes);
    if (/\.(pyc|pyo|luac|beam)$/.test(name)) return parseBytecode(bytes, name);
    // A JSON text cut off in the middle cannot be read.
    if (truncated) throw new FormatError('tooBig');
    if (name.endsWith('.heapsnapshot')) return parseHeapSnapshot(decodeText(isGzip(bytes) ? gunzipSync(bytes) : bytes));
    if (name.endsWith('.tfstate')) return parseTfstate(bytes);
    if (/\.(js\.map|css\.map|sourcemap)$/.test(name)) return parseSourceMap(bytes);
    if (/\.(graphql|gql)$/.test(name)) return parseGraphql(bytes);
    if (/\.(openapi|swagger|asyncapi)$/.test(name)) return parseOpenApiLike(bytes);
    return parseSbom(bytes);
}
