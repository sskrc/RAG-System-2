// The decoders by file extension. Each returns a JSON-like value; what JSON has
// no word for (dates, bytes, big integers, tagged values) is kept as itself.

import { ByteReader, BinaryJsonError } from './common';
import { readBson } from './bson';
import { readCbor } from './cbor';
import { readMsgpack } from './msgpack';
import { readUbjson } from './ubjson';
import { readIon } from './ion';
import { readSmile } from './smile';
import { readFlexbuffers } from './flexbuffers';

export type BinaryJsonFormat = 'msgpack' | 'cbor' | 'bson' | 'ubjson' | 'ion' | 'smile' | 'flexbuffers';

const BY_EXTENSION: Record<string, BinaryJsonFormat> = {
    msgpack: 'msgpack', cbor: 'cbor', bson: 'bson', ubj: 'ubjson', ubjson: 'ubjson',
    ion: 'ion', smile: 'smile', flexbuffers: 'flexbuffers',
};

export function binaryJsonFormatOf(filename: string): BinaryJsonFormat | null {
    const dot = filename.lastIndexOf('.');
    return dot < 0 ? null : BY_EXTENSION[filename.slice(dot + 1).toLowerCase()] ?? null;
}

/** MessagePack and CBOR files may be a sequence of values; one value is returned as itself, several as a list. */
function readSequence(bytes: Uint8Array, read: (r: ByteReader) => unknown): { value: unknown; count: number; damaged: boolean } {
    const r = new ByteReader(bytes);
    const items: unknown[] = [];
    let damaged = false;
    while (!r.done && items.length < 100_000) {
        const start = r.pos;
        try {
            items.push(read(r));
        } catch (e) {
            if (items.length === 0) throw e;
            damaged = true;
            r.pos = start;
            break;
        }
        r.nodes = 0;
    }
    return { value: items.length === 1 ? items[0] : items, count: items.length, damaged };
}

export interface BinaryJsonResult { value: unknown; count: number; damaged: boolean }

export function decodeBinaryJson(format: BinaryJsonFormat, bytes: Uint8Array): BinaryJsonResult {
    if (bytes.length === 0) throw new BinaryJsonError('empty');
    switch (format) {
        case 'msgpack': return readSequence(bytes, r => readMsgpack(r));
        case 'cbor': return readSequence(bytes, r => readCbor(r));
        case 'bson': {
            const value = readBson(bytes);
            return { value, count: Array.isArray(value) ? value.length : 1, damaged: false };
        }
        case 'ion': return readIon(bytes);
        case 'smile': return readSmile(bytes);
        case 'flexbuffers': return { value: readFlexbuffers(bytes), count: 1, damaged: false };
        default: return { value: readUbjson(bytes), count: 1, damaged: false };
    }
}

export { BinaryJsonError };
export { Special, Tagged } from './common';
