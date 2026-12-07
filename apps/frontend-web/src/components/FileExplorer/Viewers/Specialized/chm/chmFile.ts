/**
 * A CHM file (Microsoft Compiled HTML Help): the ITSF container, its directory (ITSP / PMGL chunks) and its two
 * content sections. Section 0 is stored as is; section 1 is the "MSCompressed" LZX stream, read through its control
 * data and reset table (chm/lzx.ts). Every length and offset in the file is checked against the file before it is used.
 */
import { LZX_FRAME, lzxFrames, type LzxParams } from './lzx';

export class ChmError extends Error {
    constructor(readonly code: 'format' | 'unsupported' | 'large', message: string) {
        super(message);
        this.name = 'ChmError';
    }
}

export interface ChmEntry {
    name: string;
    section: number;
    offset: number;
    length: number;
}

const MAX_ENTRIES = 200_000;
/** The largest single file read out of the compressed section. */
const MAX_FILE_BYTES = 32 * 1024 * 1024;
const COMPRESSED_PREFIX = '::DataSpace/Storage/MSCompressed/';

const u32 = (b: Uint8Array, at: number): number => {
    if (at < 0 || at + 4 > b.length) throw new ChmError('format', 'cut short');
    return (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0;
};
const u64 = (b: Uint8Array, at: number): number => {
    const lo = u32(b, at);
    const hi = u32(b, at + 4);
    if (hi >= 0x200000) throw new ChmError('format', 'length out of range');
    return hi * 4294967296 + lo;
};

export class ChmArchive {
    readonly entries: ChmEntry[] = [];
    /** Windows language id from the header (the pages' code page when they do not say). */
    readonly lcid: number;
    private readonly byName = new Map<string, ChmEntry>();
    private readonly contentOffset: number;
    private lzx: (LzxParams & { dataStart: number; dataLength: number }) | null | undefined;

    constructor(private readonly bytes: Uint8Array) {
        if (bytes.length < 0x60 || String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) !== 'ITSF') throw new ChmError('format', 'not an ITSF file');
        const version = u32(bytes, 4);
        if (version !== 2 && version !== 3) throw new ChmError('format', `ITSF version ${version}`);
        this.lcid = u32(bytes, 0x14);
        const dirOffset = u64(bytes, 0x48);
        const dirLength = u64(bytes, 0x50);
        this.contentOffset = version === 3 ? u64(bytes, 0x58) : dirOffset + dirLength;
        if (dirOffset + dirLength > bytes.length || this.contentOffset > bytes.length) throw new ChmError('format', 'directory outside the file');
        this.readDirectory(dirOffset, dirLength);
    }

    private readDirectory(at: number, length: number): void {
        const b = this.bytes;
        if (String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]) !== 'ITSP') throw new ChmError('format', 'no directory header');
        const headerLength = u32(b, at + 8);
        const chunkSize = u32(b, at + 16);
        const chunkCount = u32(b, at + 44);
        if (chunkSize < 32 || chunkSize > 1 << 20 || headerLength > length) throw new ChmError('format', 'bad chunk size');
        const first = at + headerLength;
        const chunks = Math.min(chunkCount, Math.floor((length - headerLength) / chunkSize));
        const decoder = new TextDecoder('utf-8');
        // The chunks are walked by index, not by their `next` links, so a file whose links loop cannot loop the reader.
        for (let c = 0; c < chunks; c++) {
            const start = first + c * chunkSize;
            if (b[start] !== 0x50 || b[start + 1] !== 0x4d || b[start + 2] !== 0x47 || b[start + 3] !== 0x4c) continue; // PMGL: a listing chunk
            const free = u32(b, start + 4);
            const end = start + chunkSize - Math.min(free, chunkSize - 20);
            let p = start + 20;
            const encint = (): number => {
                let v = 0;
                for (let i = 0; i < 9; i++) {
                    if (p >= end) throw new ChmError('format', 'entry past chunk');
                    const byte = b[p++];
                    v = v * 128 + (byte & 0x7f);
                    if (!(byte & 0x80)) return v;
                }
                throw new ChmError('format', 'bad integer');
            };
            while (p < end) {
                const nameLength = encint();
                if (nameLength === 0 || p + nameLength > end) break;
                const name = decoder.decode(b.subarray(p, p + nameLength));
                p += nameLength;
                const entry: ChmEntry = { name, section: encint(), offset: encint(), length: encint() };
                if (this.entries.length >= MAX_ENTRIES) throw new ChmError('large', 'too many entries');
                this.entries.push(entry);
                this.byName.set(name.toLowerCase(), entry);
            }
        }
        if (this.entries.length === 0) throw new ChmError('format', 'empty directory');
    }

    find(name: string): ChmEntry | undefined {
        return this.byName.get(name.toLowerCase());
    }

    /** The bytes of a file. */
    read(entry: ChmEntry): Uint8Array {
        if (entry.length === 0) return new Uint8Array(0);
        if (entry.length > MAX_FILE_BYTES) throw new ChmError('large', 'file too large');
        if (entry.section === 0) {
            const start = this.contentOffset + entry.offset;
            if (start + entry.length > this.bytes.length) throw new ChmError('format', 'file outside the archive');
            return this.bytes.subarray(start, start + entry.length);
        }
        if (entry.section !== 1) throw new ChmError('unsupported', `content section ${entry.section}`);
        return this.readCompressed(entry.offset, entry.length);
    }

    private control() {
        if (this.lzx !== undefined) return this.lzx;
        this.lzx = null;
        const content = this.find(`${COMPRESSED_PREFIX}Content`);
        const control = this.find(`${COMPRESSED_PREFIX}ControlData`);
        const table = [...this.entries].find((e) => e.name.startsWith(`${COMPRESSED_PREFIX}Transform/`) && e.name.endsWith('/InstanceData/ResetTable'));
        if (!content || !control || !table) return this.lzx;
        const c = this.read(control);
        if (c.length < 24 || u32(c, 4) !== 0x43585a4c) throw new ChmError('unsupported', 'not LZXC');
        const version = u32(c, 8);
        let interval = u32(c, 12);
        let window = u32(c, 16);
        if (version === 2) { interval *= LZX_FRAME; window *= LZX_FRAME; }
        const windowBits = Math.round(Math.log2(window));
        if (window === 0 || 2 ** windowBits !== window || windowBits < 15 || windowBits > 21) throw new ChmError('unsupported', 'LZX window');
        if (interval === 0 || interval % LZX_FRAME !== 0) throw new ChmError('unsupported', 'LZX reset interval');
        const t = this.read(table);
        const count = u32(t, 4);
        const entrySize = u32(t, 8);
        const tableAt = u32(t, 12);
        const compressedLength = u64(t, 24);
        if (entrySize !== 8 || u64(t, 32) !== LZX_FRAME || tableAt + count * 8 > t.length) throw new ChmError('unsupported', 'reset table');
        const offsets = new Float64Array(count + 1);
        for (let i = 0; i < count; i++) offsets[i] = u64(t, tableAt + i * 8);
        offsets[count] = compressedLength;
        this.lzx = { windowBits, resetFrames: interval / LZX_FRAME, frameOffsets: offsets, dataStart: this.contentOffset + content.offset, dataLength: content.length };
        return this.lzx;
    }

    private readCompressed(offset: number, length: number): Uint8Array {
        const lzx = this.control();
        if (!lzx) throw new ChmError('unsupported', 'no compressed section');
        const frames = lzx.frameOffsets.length - 1;
        const first = Math.floor(offset / LZX_FRAME);
        const last = Math.floor((offset + length - 1) / LZX_FRAME);
        if (last >= frames) throw new ChmError('format', 'file outside the compressed stream');
        const from = first - (first % lzx.resetFrames);
        if ((last - from + 1) * LZX_FRAME > 128 * 1024 * 1024) throw new ChmError('large', 'reset interval too long');
        if (lzx.dataStart + lzx.dataLength > this.bytes.length) throw new ChmError('format', 'compressed data outside the file');
        const stream = this.bytes.subarray(lzx.dataStart, lzx.dataStart + lzx.dataLength);
        const out = lzxFrames(stream, lzx, from, last);
        const at = offset - from * LZX_FRAME;
        return out.subarray(at, at + length);
    }
}
