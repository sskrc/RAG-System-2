// Binary property list (bplist00) parser.
//
// Self-contained because bplist-parser on npm requires Node's fs at module
// load and cannot run in the browser.
//
// Every number in the trailer and in an object's header is the file speaking,
// so each one is checked against the bytes before it becomes a loop bound
// (PA-218): the offset table has to fit between the header and the trailer,
// a container cannot hold more references than it has bytes for, and a
// reference must name an object that exists. Objects may share children (a
// plist is a DAG), so the walk also carries an ancestor stack for cycles and
// a ceiling on the nodes it builds - forty levels of an array that lists the
// next array twice would otherwise be 2^40 nodes from a few hundred bytes.

import { ExpansionBudget, boundedCount } from '../Common/parseLimits';

export type PlistValue = null | boolean | number | string | PlistValue[] | { [key: string]: PlistValue };

const TRAILER_SIZE = 32;
const HEADER_SIZE = 8;
/** Nodes built for one file; the tree view renders lazily, so this is memory, not paint. */
export const MAX_PLIST_NODES = 200_000;
const MAX_DEPTH = 64;

export const PLIST_TRUNCATED = '(truncated)';
export const PLIST_CYCLE = '(cycle)';
export const PLIST_BAD_REF = '(bad reference)';

export const parseBinaryPlist = (buffer: ArrayBuffer): PlistValue => {
    const bytes = new Uint8Array(buffer);
    const view = new DataView(buffer);
    if (buffer.byteLength < HEADER_SIZE + TRAILER_SIZE) throw new Error('Not a binary plist');
    const magic = new TextDecoder('ascii').decode(bytes.subarray(0, 8));
    if (!magic.startsWith('bplist0')) throw new Error('Not a binary plist');

    // Trailer: last 32 bytes
    const trailerOffset = buffer.byteLength - TRAILER_SIZE;
    const offsetSize = view.getUint8(trailerOffset + 6);
    const objectRefSize = view.getUint8(trailerOffset + 7);
    const numObjects = Number(view.getBigUint64(trailerOffset + 8));
    const topObject = Number(view.getBigUint64(trailerOffset + 16));
    const offsetTableOffset = Number(view.getBigUint64(trailerOffset + 24));

    if (offsetSize < 1 || offsetSize > 8 || objectRefSize < 1 || objectRefSize > 8) {
        throw new Error('Corrupt binary plist: bad integer sizes in the trailer');
    }
    // The table sits after the objects and before the trailer, one entry per
    // object, so both its start and its length are bounded by the file.
    if (numObjects < 1 || offsetTableOffset < HEADER_SIZE
        || offsetTableOffset + numObjects * offsetSize > trailerOffset) {
        throw new Error('Corrupt binary plist: the offset table does not fit in the file');
    }
    if (topObject >= numObjects) throw new Error('Corrupt binary plist: the top object does not exist');

    const readUIntAt = (offset: number, size: number): number => {
        let value = 0;
        for (let i = 0; i < size; i++) {
            value = value * 256 + (bytes[offset + i] ?? 0);
        }
        return value;
    };

    const offsetTable = new Array<number>(numObjects);
    for (let i = 0; i < numObjects; i++) {
        offsetTable[i] = readUIntAt(offsetTableOffset + i * offsetSize, offsetSize);
    }

    const budget = new ExpansionBudget(MAX_PLIST_NODES, MAX_DEPTH);

    const parseRef = (index: number): PlistValue => {
        if (!(index < numObjects)) return PLIST_BAD_REF;
        if (budget.depth >= MAX_DEPTH) return '(too deep)';
        const value = budget.enter(String(index), () => parseObject(index));
        if (value !== undefined) return value;
        return budget.exhausted ? PLIST_TRUNCATED : PLIST_CYCLE;
    };

    const parseObject = (index: number): PlistValue => {
        const offset = offsetTable[index];
        if (offset < HEADER_SIZE || offset >= offsetTableOffset) return PLIST_BAD_REF;
        const marker = bytes[offset];
        const type = marker >> 4;
        const info = marker & 0x0f;

        const readLength = (): { length: number; start: number } => {
            if (info !== 0x0f) return { length: info, start: offset + 1 };
            // Length follows as an int object
            const intMarker = bytes[offset + 1];
            const intSize = Math.min(8, 1 << (intMarker & 0x0f));
            return { length: readUIntAt(offset + 2, intSize), start: offset + 2 + intSize };
        };
        /** How many `size`-byte items fit between `start` and the offset table. */
        const room = (start: number, size: number) => Math.max(0, Math.floor((offsetTableOffset - start) / size));

        switch (type) {
            case 0x0: // null / bool / fill
                if (info === 0x08) return false;
                if (info === 0x09) return true;
                return null;
            case 0x1: { // int
                const size = 1 << info;
                if (size === 8) {
                    return offset + 9 <= buffer.byteLength ? Number(view.getBigInt64(offset + 1)) : null;
                }
                if (size > 8) return null;
                return readUIntAt(offset + 1, size);
            }
            case 0x2: { // real
                const size = 1 << info;
                if (offset + 1 + size > buffer.byteLength) return null;
                if (size === 4) return view.getFloat32(offset + 1);
                if (size === 8) return view.getFloat64(offset + 1);
                return null;
            }
            case 0x3: { // date: seconds since 2001-01-01
                if (offset + 9 > buffer.byteLength) return null;
                const seconds = view.getFloat64(offset + 1);
                const date = new Date((seconds + 978307200) * 1000);
                return Number.isNaN(date.getTime()) ? null : date.toISOString();
            }
            case 0x4: { // data
                const { length, start } = readLength();
                const hex = Array.from(bytes.subarray(start, start + Math.min(length, 64)))
                    .map(b => b.toString(16).padStart(2, '0')).join(' ');
                return `<data ${length} bytes: ${hex}${length > 64 ? '…' : ''}>`;
            }
            case 0x5: { // ASCII string
                const { length, start } = readLength();
                return new TextDecoder('ascii').decode(bytes.subarray(start, start + boundedCount(length, room(start, 1), Infinity)));
            }
            case 0x6: { // UTF-16BE string
                const { length, start } = readLength();
                const chars = boundedCount(length, room(start, 2), Infinity);
                let out = '';
                for (let i = 0; i < chars; i++) {
                    out += String.fromCharCode(view.getUint16(start + i * 2));
                }
                return out;
            }
            case 0x8: { // UID
                const size = info + 1;
                return `<uid ${readUIntAt(offset + 1, Math.min(size, 8))}>`;
            }
            case 0xa: // array
            case 0xc: { // set
                const { length, start } = readLength();
                const count = boundedCount(length, room(start, objectRefSize), MAX_PLIST_NODES);
                const items: PlistValue[] = [];
                for (let i = 0; i < count; i++) {
                    if (budget.exhausted) { items.push(PLIST_TRUNCATED); break; }
                    items.push(parseRef(readUIntAt(start + i * objectRefSize, objectRefSize)));
                }
                return items;
            }
            case 0xd: { // dict: every key ref, then every value ref
                const { length, start } = readLength();
                // The values start `length` refs in, so a length the bytes
                // cannot hold leaves no way to pair keys with values.
                if (length > room(start, 2 * objectRefSize)) return PLIST_BAD_REF;
                const count = boundedCount(length, length, MAX_PLIST_NODES);
                const result: Record<string, PlistValue> = {};
                for (let i = 0; i < count; i++) {
                    if (budget.exhausted) { result['…'] = PLIST_TRUNCATED; break; }
                    const keyRef = readUIntAt(start + i * objectRefSize, objectRefSize);
                    const valueRef = readUIntAt(start + (length + i) * objectRefSize, objectRefSize);
                    const key = parseRef(keyRef);
                    result[typeof key === 'string' ? key : String(key)] = parseRef(valueRef);
                }
                return result;
            }
            default:
                return `<unknown type 0x${type.toString(16)}>`;
        }
    };

    return parseRef(topObject);
};
