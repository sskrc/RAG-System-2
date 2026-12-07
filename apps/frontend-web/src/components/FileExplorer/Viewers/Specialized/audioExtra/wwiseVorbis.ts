/**
 * Audiokinetic Wwise Vorbis (`.wem` with codec tag 0xFFFF) rebuilt into a standard Ogg Vorbis
 * stream the browser can decode. Wwise strips the Vorbis headers (the identification and comment
 * packets are dropped, codebooks become ids into a shared library, floors/residues/mappings lose
 * some fields) and, in newer files, the audio packets lose their type and window bits. This puts
 * all of that back.
 *
 * The approach and the packet layouts follow ww2ogg by hcs, rewritten here.
 *
 * ww2ogg is distributed under this licence, which also covers the codebook data in wwiseCodebooks.ts:
 *
 *   Copyright (c) 2002, Xiph.org Foundation
 *   Copyright (c) 2009-2016, Adam Gashlin
 *
 *   Redistribution and use in source and binary forms, with or without modification, are permitted
 *   provided that the following conditions are met:
 *   - Redistributions of source code must retain the above copyright notice, this list of conditions
 *     and the following disclaimer.
 *   - Redistributions in binary form must reproduce the above copyright notice, this list of
 *     conditions and the following disclaimer in the documentation and/or other materials provided
 *     with the distribution.
 *   - Neither the name of the Xiph.org Foundation nor the names of its contributors may be used to
 *     endorse or promote products derived from this software without specific prior written
 *     permission.
 *
 *   THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR
 *   IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND
 *   FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE FOUNDATION OR
 *   CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
 *   CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
 *   SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
 *   THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR
 *   OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
 *   POSSIBILITY OF SUCH DAMAGE.
 */

import { inflateSync } from 'fflate';
import { FormatError } from './bytes';

// ───────────────────────── bits ─────────────────────────

/** Vorbis reads bits least significant first. */
class BitSource {
    pos = 0;
    constructor(private readonly bytes: Uint8Array, private readonly start: number, private readonly end: number) {}
    bit(): number {
        const at = this.start + (this.pos >> 3);
        if (at >= this.end) throw new FormatError('setup packet ended early');
        const b = (this.bytes[at] >> (this.pos & 7)) & 1;
        this.pos++;
        return b;
    }
    bits(n: number): number {
        let v = 0;
        for (let i = 0; i < n; i++) v += this.bit() * 2 ** i;
        return v;
    }
}

const ilog = (v: number): number => { let r = 0; while (v) { r++; v = Math.floor(v / 2); } return r; };

const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let r = i << 24;
        for (let k = 0; k < 8; k++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
        t[i] = r >>> 0;
    }
    return t;
})();

function oggCrc(page: Uint8Array): number {
    let crc = 0;
    for (let i = 0; i < page.length; i++) crc = ((crc << 8) ^ CRC_TABLE[((crc >>> 24) ^ page[i]) & 0xff]) >>> 0;
    return crc;
}

const MAX_PAYLOAD = 255 * 255;

/** Packs bits into packets and writes each packet as one Ogg page. */
class OggBitWriter {
    private readonly out: number[] = [];
    private payload: number[] = [];
    private cur = 0;
    private stored = 0;
    private first = true;
    private seq = 0;
    /** The granule position of the next page; null writes the Ogg "unknown" value. */
    granule: number | null = 0;

    bit(b: number): void {
        if (b) this.cur |= 1 << this.stored;
        if (++this.stored === 8) this.flushBits();
    }
    bits(v: number, n: number): void { for (let i = 0; i < n; i++) this.bit(Math.floor(v / 2 ** i) & 1); }
    private flushBits(): void {
        if (this.stored === 0) return;
        if (this.payload.length >= MAX_PAYLOAD) throw new FormatError('packet too large');
        this.payload.push(this.cur);
        this.cur = 0;
        this.stored = 0;
    }
    flushPage(last = false): void {
        this.flushBits();
        const size = this.payload.length;
        if (size === 0) return;
        let segments = Math.floor((size + 255) / 255);
        if (segments === 256) segments = 255;
        const page = new Uint8Array(27 + segments + size);
        page.set([0x4f, 0x67, 0x67, 0x53, 0, (this.first ? 2 : 0) | (last ? 4 : 0)]);
        const dv = new DataView(page.buffer);
        if (this.granule === null) { dv.setUint32(6, 0xffffffff, true); dv.setUint32(10, 0xffffffff, true); } else { dv.setUint32(6, this.granule >>> 0, true); dv.setUint32(10, Math.floor(this.granule / 2 ** 32), true); }
        dv.setUint32(14, 1, true);
        dv.setUint32(18, this.seq, true);
        page[26] = segments;
        let left = size;
        for (let i = 0; i < segments; i++) { page[27 + i] = left >= 255 ? 255 : left; left -= page[27 + i]; }
        page.set(this.payload, 27 + segments);
        dv.setUint32(22, oggCrc(page), true);
        for (const b of page) this.out.push(b);
        this.seq++;
        this.first = false;
        this.payload = [];
    }
    result(): Uint8Array { this.flushPage(); return Uint8Array.from(this.out); }
}

// ───────────────────────── codebooks ─────────────────────────

class CodebookLibrary {
    private readonly data: Uint8Array;
    private readonly offsets: number[] = [];
    constructor(b64: string) {
        const z = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
        const raw = inflateSync(z);
        const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
        const tableAt = dv.getUint32(raw.length - 4, true);
        for (let p = tableAt; p + 4 <= raw.length; p += 4) this.offsets.push(dv.getUint32(p, true));
        this.data = raw.subarray(0, tableAt);
    }
    /** Writes codebook `id` as a standard Vorbis codebook. */
    rebuild(id: number, bos: OggBitWriter): void {
        if (id < 0 || id >= this.offsets.length - 1) throw new FormatError(`invalid codebook id 0x${id.toString(16)}`);
        const from = this.offsets[id], to = this.offsets[id + 1];
        const bis = new BitSource(this.data, from, to);
        rebuildCodebook(bis, bos);
        if (((bis.pos >> 3) + 1) !== to - from) throw new FormatError('codebook size mismatch');
    }
}

/** The number of lookup values of a type-1 lookup table (from Tremor). */
function maptype1Quantvals(entries: number, dimensions: number): number {
    const bits = ilog(entries);
    let vals = Math.floor(entries / 2 ** (Math.floor(((bits - 1) * (dimensions - 1)) / dimensions)));
    for (;;) {
        let acc = 1, acc1 = 1;
        for (let i = 0; i < dimensions; i++) { acc *= vals; acc1 *= vals + 1; }
        if (acc <= entries && acc1 > entries) return vals;
        if (acc > entries) vals--; else vals++;
    }
}

function copyLookup(bis: BitSource, bos: OggBitWriter, entries: number, dimensions: number, lookupType: number): void {
    if (lookupType === 0) return;
    if (lookupType !== 1) throw new FormatError('unsupported codebook lookup type');
    const min = bis.bits(32), max = bis.bits(32), valueLength = bis.bits(4), sequence = bis.bit();
    bos.bits(min, 32); bos.bits(max, 32); bos.bits(valueLength, 4); bos.bit(sequence);
    const n = maptype1Quantvals(entries, dimensions);
    const w = valueLength + 1;
    for (let i = 0; i < n; i++) bos.bits(bis.bits(w), w);
}

/** A Wwise-stripped codebook (4-bit dimensions, 14-bit entry count, shortened fields) to the standard form. */
function rebuildCodebook(bis: BitSource, bos: OggBitWriter): void {
    const dimensions = bis.bits(4);
    const entries = bis.bits(14);
    bos.bits(0x564342, 24); bos.bits(dimensions, 16); bos.bits(entries, 24);
    const ordered = bis.bit();
    bos.bit(ordered);
    if (ordered) {
        const initial = bis.bits(5);
        bos.bits(initial, 5);
        let current = 0;
        while (current < entries) {
            const w = ilog(entries - current);
            const number = bis.bits(w);
            bos.bits(number, w);
            current += number;
        }
        if (current > entries) throw new FormatError('codebook entries out of range');
    } else {
        const lengthBits = bis.bits(3);
        const sparse = bis.bit();
        if (lengthBits === 0 || lengthBits > 5) throw new FormatError('codebook length width');
        bos.bit(sparse);
        for (let i = 0; i < entries; i++) {
            let present = 1;
            if (sparse) { present = bis.bit(); bos.bit(present); }
            if (present) bos.bits(bis.bits(lengthBits), 5);
        }
    }
    const lookup = bis.bit();
    bos.bits(lookup, 4);
    copyLookup(bis, bos, entries, dimensions, lookup);
}

/** A complete standard codebook inside the setup (full-setup / triad files), copied through. */
function copyCodebook(bis: BitSource, bos: OggBitWriter): void {
    const id = bis.bits(24), dimensions = bis.bits(16), entries = bis.bits(24);
    if (id !== 0x564342) throw new FormatError('invalid codebook identifier');
    bos.bits(id, 24); bos.bits(dimensions, 16); bos.bits(entries, 24);
    const ordered = bis.bit();
    bos.bit(ordered);
    if (ordered) {
        bos.bits(bis.bits(5), 5);
        let current = 0;
        while (current < entries) {
            const w = ilog(entries - current);
            const number = bis.bits(w);
            bos.bits(number, w);
            current += number;
        }
        if (current > entries) throw new FormatError('codebook entries out of range');
    } else {
        const sparse = bis.bit();
        bos.bit(sparse);
        for (let i = 0; i < entries; i++) {
            let present = 1;
            if (sparse) { present = bis.bit(); bos.bit(present); }
            if (present) bos.bits(bis.bits(5), 5);
        }
    }
    const lookup = bis.bits(4);
    bos.bits(lookup, 4);
    copyLookup(bis, bos, entries, dimensions, lookup);
}

// ───────────────────────── file ─────────────────────────

interface WemVorbis {
    little: boolean;
    channels: number;
    sampleRate: number;
    avgBytes: number;
    sampleCount: number;
    loop: [number, number] | null;
    dataOffset: number;
    dataSize: number;
    setupOffset: number;
    firstAudioOffset: number;
    blocksize0: number;
    blocksize1: number;
    noGranule: boolean;
    headerTriad: boolean;
    oldPacketHeaders: boolean;
    modPackets: boolean;
}

function parseWem(bytes: Uint8Array): WemVorbis {
    const tag = (at: number) => String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
    if (bytes.length < 12 || (tag(0) !== 'RIFF' && tag(0) !== 'RIFX') || tag(8) !== 'WAVE') throw new FormatError('not a Wwise RIFF');
    const little = tag(0) === 'RIFF';
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const u16 = (at: number) => dv.getUint16(at, little);
    const u32 = (at: number) => dv.getUint32(at, little);
    const riffSize = Math.min(u32(4) + 8, bytes.length);
    const chunks = new Map<string, { offset: number; size: number }>();
    for (let p = 12; p + 8 <= riffSize;) {
        const size = u32(p + 4);
        chunks.set(tag(p), { offset: p + 8, size });
        p += 8 + size;
    }
    const fmt = chunks.get('fmt '), data = chunks.get('data');
    if (!fmt || !data) throw new FormatError('no fmt or data chunk');
    let vorb = chunks.get('vorb') ?? null;
    if (!vorb && fmt.size !== 0x42) throw new FormatError('not Wwise Vorbis (no vorb data)');
    if (vorb && fmt.size !== 0x28 && fmt.size !== 0x18 && fmt.size !== 0x12) throw new FormatError('unexpected fmt size');
    if (!vorb) vorb = { offset: fmt.offset + 0x18, size: -1 };
    if (u16(fmt.offset) !== 0xffff) throw new FormatError('not a Vorbis codec id');
    const channels = u16(fmt.offset + 2);
    const sampleRate = u32(fmt.offset + 4);
    const avgBytes = u32(fmt.offset + 8);
    if (channels < 1 || channels > 255 || sampleRate < 1) throw new FormatError('bad fmt');

    let loop: [number, number] | null = null;
    const smpl = chunks.get('smpl');
    if (smpl && smpl.offset + 0x34 <= bytes.length && u32(smpl.offset + 0x1c) === 1) loop = [u32(smpl.offset + 0x2c), u32(smpl.offset + 0x30)];

    const vs = vorb.size;
    if (![-1, 0x28, 0x2a, 0x2c, 0x32, 0x34].includes(vs)) throw new FormatError('unknown vorb size');
    const v = vorb.offset;
    const sampleCount = u32(v);
    let noGranule = false, modPackets = false;
    let at: number;
    if (vs === -1 || vs === 0x2a) {
        noGranule = true;
        const signal = u32(v + 4);
        if (signal !== 0x4a && signal !== 0x4b && signal !== 0x69 && signal !== 0x70) modPackets = true;
        at = v + 0x10;
    } else at = v + 0x18;
    const setupOffset = u32(at), firstAudioOffset = u32(at + 4);
    let headerTriad = false, oldPacketHeaders = false, blocksize0 = 0, blocksize1 = 0;
    if (vs === 0x28 || vs === 0x2c) { headerTriad = true; oldPacketHeaders = true; }
    else {
        const b = vs === -1 || vs === 0x2a ? v + 0x24 : v + 0x2c;
        blocksize0 = bytes[b + 4];
        blocksize1 = bytes[b + 5];
    }
    if (loop) {
        loop = [loop[0], loop[1] === 0 ? sampleCount : loop[1] + 1];
        if (loop[0] >= sampleCount || loop[1] > sampleCount || loop[0] > loop[1]) loop = null;
    }
    return {
        little, channels, sampleRate, avgBytes, sampleCount, loop, dataOffset: data.offset, dataSize: Math.min(data.size, bytes.length - data.offset),
        setupOffset, firstAudioOffset, blocksize0, blocksize1, noGranule, headerTriad, oldPacketHeaders, modPackets,
    };
}

interface Packet { payload: number; size: number; granule: number; next: number; headerSize: number }

function readPacket(bytes: Uint8Array, w: WemVorbis, at: number, eightByte: boolean): Packet {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const le = w.little;
    if (at + 2 > bytes.length) throw new FormatError('packet header truncated');
    if (eightByte) {
        if (at + 8 > bytes.length) throw new FormatError('packet header truncated');
        const size = dv.getUint32(at, le), granule = dv.getUint32(at + 4, le);
        return { payload: at + 8, size, granule, next: at + 8 + size, headerSize: 8 };
    }
    const size = dv.getUint16(at, le);
    if (w.noGranule) return { payload: at + 2, size, granule: 0, next: at + 2 + size, headerSize: 2 };
    if (at + 6 > bytes.length) throw new FormatError('packet header truncated');
    return { payload: at + 6, size, granule: dv.getUint32(at + 2, le), next: at + 6 + size, headerSize: 6 };
}

const VORBIS = [0x76, 0x6f, 0x72, 0x62, 0x69, 0x73];

function packetHeader(os: OggBitWriter, type: number): void {
    os.bits(type, 8);
    for (const c of VORBIS) os.bits(c, 8);
}

interface ConvertOptions {
    /** `stock` / `aotuv`: codebook ids into a library; `inline`: codebooks inside the setup packet. */
    codebooks: 'stock' | 'aotuv' | 'inline';
    fullSetup: boolean;
    modPackets: boolean;
}

interface Libraries { stock: CodebookLibrary | null; aotuv: CodebookLibrary | null }

function writeIdentificationAndComment(os: OggBitWriter, w: WemVorbis): void {
    packetHeader(os, 1);
    os.bits(0, 32);
    os.bits(w.channels, 8);
    os.bits(w.sampleRate, 32);
    os.bits(0, 32);
    os.bits(w.avgBytes * 8, 32);
    os.bits(0, 32);
    os.bits(w.blocksize0, 4);
    os.bits(w.blocksize1, 4);
    os.bit(1);
    os.flushPage();

    packetHeader(os, 3);
    const vendor = 'converted from Audiokinetic Wwise';
    os.bits(vendor.length, 32);
    for (let i = 0; i < vendor.length; i++) os.bits(vendor.charCodeAt(i), 8);
    const comments = w.loop ? [`LoopStart=${w.loop[0]}`, `LoopEnd=${w.loop[1]}`] : [];
    os.bits(comments.length, 32);
    for (const c of comments) {
        os.bits(c.length, 32);
        for (let i = 0; i < c.length; i++) os.bits(c.charCodeAt(i), 8);
    }
    os.bit(1);
    os.flushPage();
}

/** Floors, residues, mappings and modes of a stripped setup packet back to the standard layout; returns the modes' block flags. */
function rebuildSetupBody(ss: BitSource, os: OggBitWriter, w: WemVorbis, codebookCount: number): boolean[] {
    const copy = (n: number): number => { const v = ss.bits(n); os.bits(v, n); return v; };
    // time domain transforms: a placeholder
    os.bits(0, 6);
    os.bits(0, 16);

    const floorCount = copy(6) + 1;
    for (let i = 0; i < floorCount; i++) {
        os.bits(1, 16);
        const partitions = copy(5);
        const classOf: number[] = [];
        let maxClass = 0;
        for (let j = 0; j < partitions; j++) { const c = copy(4); classOf.push(c); if (c > maxClass) maxClass = c; }
        const dims: number[] = [];
        for (let j = 0; j <= maxClass; j++) {
            dims.push(copy(3) + 1);
            const subclasses = copy(2);
            if (subclasses !== 0) { if (copy(8) >= codebookCount) throw new FormatError('invalid floor1 masterbook'); }
            for (let k = 0; k < 1 << subclasses; k++) {
                const book = copy(8) - 1;
                if (book >= 0 && book >= codebookCount) throw new FormatError('invalid floor1 subclass book');
            }
        }
        copy(2);
        const rangeBits = copy(4);
        for (let j = 0; j < partitions; j++) for (let k = 0; k < dims[classOf[j]]; k++) copy(rangeBits);
    }

    const residueCount = copy(6) + 1;
    for (let i = 0; i < residueCount; i++) {
        const type = ss.bits(2);
        os.bits(type, 16);
        if (type > 2) throw new FormatError('invalid residue type');
        copy(24); copy(24); copy(24);
        const classifications = copy(6) + 1;
        if (copy(8) >= codebookCount) throw new FormatError('invalid residue classbook');
        const cascade: number[] = [];
        for (let j = 0; j < classifications; j++) {
            const low = copy(3);
            let high = 0;
            if (copy(1)) high = copy(5);
            cascade.push(high * 8 + low);
        }
        for (let j = 0; j < classifications; j++) {
            for (let k = 0; k < 8; k++) if (cascade[j] & (1 << k)) { if (copy(8) >= codebookCount) throw new FormatError('invalid residue book'); }
        }
    }

    const mappingCount = copy(6) + 1;
    for (let i = 0; i < mappingCount; i++) {
        os.bits(0, 16);
        const submapsFlag = copy(1);
        let submaps = 1;
        if (submapsFlag) submaps = copy(4) + 1;
        if (copy(1)) {
            const steps = copy(8) + 1;
            for (let j = 0; j < steps; j++) {
                const wBits = ilog(w.channels - 1);
                const magnitude = copy(wBits), angle = copy(wBits);
                if (angle === magnitude || magnitude >= w.channels || angle >= w.channels) throw new FormatError('invalid coupling');
            }
        }
        if (copy(2) !== 0) throw new FormatError('mapping reserved field nonzero');
        if (submaps > 1) for (let j = 0; j < w.channels; j++) { if (copy(4) >= submaps) throw new FormatError('mapping mux out of range'); }
        for (let j = 0; j < submaps; j++) {
            copy(8);
            if (copy(8) >= floorCount) throw new FormatError('invalid floor mapping');
            if (copy(8) >= residueCount) throw new FormatError('invalid residue mapping');
        }
    }

    const modeCount = copy(6) + 1;
    const blockflags: boolean[] = [];
    for (let i = 0; i < modeCount; i++) {
        const flag = copy(1);
        blockflags.push(flag !== 0);
        os.bits(0, 16);
        os.bits(0, 16);
        if (copy(8) >= mappingCount) throw new FormatError('invalid mode mapping');
    }
    os.bit(1);
    return blockflags;
}

function convert(bytes: Uint8Array, w: WemVorbis, opt: ConvertOptions, libs: Libraries): Uint8Array {
    const os = new OggBitWriter();
    let modeBlockflag: boolean[] | null = null;
    let modeBits = 0;
    const audioStart = w.dataOffset + w.firstAudioOffset;

    if (w.headerTriad) {
        // The identification, comment and (standard, inline-codebook) setup packets are all present.
        let offset = w.dataOffset + w.setupOffset;
        for (const type of [1, 3]) {
            const p = readPacket(bytes, w, offset, true);
            if (p.granule !== 0) throw new FormatError('header packet granule != 0');
            if (bytes[p.payload] !== type) throw new FormatError('wrong header packet type');
            for (let i = 0; i < p.size; i++) os.bits(bytes[p.payload + i], 8);
            os.flushPage();
            offset = p.next;
        }
        const p = readPacket(bytes, w, offset, true);
        if (p.granule !== 0) throw new FormatError('setup packet granule != 0');
        const ss = new BitSource(bytes, p.payload, p.payload + p.size);
        if (ss.bits(8) !== 5) throw new FormatError('wrong header packet type');
        os.bits(5, 8);
        for (let i = 0; i < 6; i++) os.bits(ss.bits(8), 8);
        const count = ss.bits(8);
        os.bits(count, 8);
        for (let i = 0; i <= count; i++) copyCodebook(ss, os);
        while (ss.pos < p.size * 8) os.bit(ss.bit());
        os.flushPage();
        if (p.next !== audioStart) throw new FormatError('first audio packet does not follow the setup packet');
        // The modes are needed only for modified packets, which this layout never has.
    } else {
        writeIdentificationAndComment(os, w);
        const p = readPacket(bytes, w, w.dataOffset + w.setupOffset, false);
        if (p.granule !== 0) throw new FormatError('setup packet granule != 0');
        const ss = new BitSource(bytes, p.payload, p.payload + p.size);
        packetHeader(os, 5);
        const countLess1 = ss.bits(8);
        os.bits(countLess1, 8);
        const count = countLess1 + 1;
        if (opt.codebooks === 'inline') {
            for (let i = 0; i < count; i++) { if (opt.fullSetup) copyCodebook(ss, os); else rebuildCodebook(ss, os); }
        } else {
            const lib = libs[opt.codebooks];
            if (!lib) throw new FormatError('codebook library missing');
            for (let i = 0; i < count; i++) lib.rebuild(ss.bits(10), os);
        }
        if (opt.fullSetup) {
            os.bits(0, 6);
            os.bits(0, 16);
            while (ss.pos < p.size * 8) os.bit(ss.bit());
        } else {
            modeBlockflag = rebuildSetupBody(ss, os, w, count);
            modeBits = ilog(modeBlockflag.length - 1);
        }
        os.flushPage();
        if (Math.floor((ss.pos + 7) / 8) !== p.size) throw new FormatError('setup packet not read exactly');
        if (p.next !== audioStart) throw new FormatError('first audio packet does not follow the setup packet');
    }

    const end = w.dataOffset + w.dataSize;
    let offset = audioStart;
    let prevBlockflag = false;
    // Without granules in the file (the 2-byte packet headers) they are rebuilt from the blocks' sizes when the modes are known.
    const shortBlock = 2 ** w.blocksize0, longBlock = 2 ** w.blocksize1;
    let prevBlock = 0, produced = 0;
    while (offset < end) {
        const p = readPacket(bytes, w, offset, w.oldPacketHeaders);
        if (offset + p.headerSize > end) throw new FormatError('page header truncated');
        if (p.payload + p.size > bytes.length) throw new FormatError('file truncated');
        let from = p.payload;
        if (!w.noGranule) os.granule = p.granule === 0xffffffff ? null : p.granule;
        else if (modeBlockflag && p.size > 0) {
            const mode = (opt.modPackets ? bytes[p.payload] : bytes[p.payload] >> 1) & ((1 << modeBits) - 1);
            const block = modeBlockflag[mode] ? longBlock : shortBlock;
            if (prevBlock) produced += prevBlock / 4 + block / 4;
            prevBlock = block;
            os.granule = produced;
        } else os.granule = null;
        if (opt.modPackets && !w.oldPacketHeaders && p.size > 0) {
            if (!modeBlockflag) throw new FormatError('modes are unknown');
            // The packet type bit and the window bits were dropped; rebuild them around the mode number.
            os.bit(0);
            const first = bytes[from];
            const mode = first & ((1 << modeBits) - 1);
            os.bits(mode, modeBits);
            if (modeBlockflag[mode] === undefined) throw new FormatError('mode number out of range');
            if (modeBlockflag[mode]) {
                let nextFlag = false;
                if (p.next + p.headerSize <= end) {
                    const n = readPacket(bytes, w, p.next, false);
                    if (n.size > 0) {
                        const nm = bytes[n.payload] & ((1 << modeBits) - 1);
                        nextFlag = modeBlockflag[nm] ?? false;
                    }
                }
                os.bit(prevBlockflag ? 1 : 0);
                os.bit(nextFlag ? 1 : 0);
            }
            prevBlockflag = modeBlockflag[mode];
            os.bits(first >> modeBits, 8 - modeBits);
            from++;
        }
        for (let i = from; i < p.payload + p.size; i++) os.bits(bytes[i], 8);
        offset = p.next;
        const last = offset >= end;
        if (last && w.noGranule && w.sampleCount > 0) os.granule = w.sampleCount;
        os.flushPage(last);
    }
    if (offset > end) throw new FormatError('page truncated');
    return os.result();
}

/** Loop points (in the file's own sample rate) the .wem carries, for the caller to set on the decoded clip. */
export function wemLoop(bytes: Uint8Array): { sampleRate: number; start: number; end: number } | null {
    try {
        const w = parseWem(bytes);
        return w.loop ? { sampleRate: w.sampleRate, start: w.loop[0], end: w.loop[1] } : null;
    } catch { return null; }
}

let libraries: Promise<Libraries> | null = null;

async function loadLibraries(): Promise<Libraries> {
    libraries ??= import('./wwiseCodebooks').then(m => ({ stock: new CodebookLibrary(m.STOCK_CODEBOOKS_B64), aotuv: new CodebookLibrary(m.AOTUV_CODEBOOKS_B64) }));
    return libraries;
}

/**
 * The Ogg Vorbis streams a .wem could be, most likely first. The files differ in ways the header does
 * not always say (which codebook library, whether packets were modified), so the caller tries each
 * until the browser's decoder accepts one.
 */
export async function* wemOggCandidates(bytes: Uint8Array): AsyncGenerator<Uint8Array> {
    const w = parseWem(bytes);
    const libs = await loadLibraries();
    const tries: ConvertOptions[] = w.headerTriad
        ? [{ codebooks: 'inline', fullSetup: true, modPackets: false }]
        : [
            { codebooks: 'stock', fullSetup: false, modPackets: w.modPackets },
            { codebooks: 'aotuv', fullSetup: false, modPackets: w.modPackets },
            { codebooks: 'stock', fullSetup: false, modPackets: !w.modPackets },
            { codebooks: 'aotuv', fullSetup: false, modPackets: !w.modPackets },
            { codebooks: 'inline', fullSetup: false, modPackets: w.modPackets },
            { codebooks: 'inline', fullSetup: true, modPackets: false },
        ];
    let lastError: unknown = null;
    let yielded = false;
    for (const t of tries) {
        let ogg: Uint8Array;
        try { ogg = convert(bytes, w, t, libs); } catch (e) { lastError = e; continue; }
        yielded = true;
        yield ogg;
    }
    if (!yielded) throw lastError instanceof Error ? lastError : new FormatError('cannot rebuild the Vorbis stream');
}
