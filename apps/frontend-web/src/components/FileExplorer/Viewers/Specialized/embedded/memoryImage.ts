/**
 * Firmware images that say "these bytes go to these addresses": Intel HEX,
 * Motorola S-record, TI-TXT and UF2. Each reader returns the same shape: the
 * bytes as address ranges (adjacent and overlapping records joined, a later
 * record winning), the checksums that failed, and a few facts for the header.
 *
 *   Intel HEX  https://en.wikipedia.org/wiki/Intel_HEX
 *   S-record   https://en.wikipedia.org/wiki/SREC_(file_format)
 *   UF2        https://github.com/microsoft/uf2
 */

import { hex0x, latin1Text, splitLines } from './format';

export interface MemSegment {
    start: number;
    data: Uint8Array;
}

export interface Uf2Block {
    no: number;
    addr: number;
    size: number;
    flags: number;
    family: string;
}

export interface MemImage {
    format: 'ihex' | 'srec' | 'titxt' | 'uf2';
    segments: MemSegment[];
    /** Header rows: [key id, value]. */
    info: [string, string][];
    /** Note ids (`preview.embedded.note.<id>`). */
    notes: string[];
    /** Records whose checksum failed or that could not be read. */
    bad: number;
    records: number;
    totalBytes: number;
    /** The text the image was read from (the three text formats). */
    text?: string;
    blocks?: Uf2Block[];
}

/** Most bytes the dump holds: 1 Mi rows of 16 stays within a scroll height the browser can give. */
const MAX_IMAGE_BYTES = 16 * 1024 * 1024;
const MAX_BLOCK_ROWS = 4000;

interface Chunk {
    addr: number;
    data: Uint8Array;
}

/** Chunks in file order to address ranges; `capped` when the ranges would pass MAX_IMAGE_BYTES. */
function buildSegments(chunks: Chunk[]): { segments: MemSegment[]; capped: boolean } {
    const order = chunks.map((_, i) => i).sort((a, b) => chunks[a].addr - chunks[b].addr || a - b);
    const groups: { start: number; end: number; list: number[] }[] = [];
    for (const i of order) {
        const c = chunks[i];
        const g = groups[groups.length - 1];
        if (g && c.addr <= g.end) {
            g.list.push(i);
            g.end = Math.max(g.end, c.addr + c.data.length);
        } else groups.push({ start: c.addr, end: c.addr + c.data.length, list: [i] });
    }
    const segments: MemSegment[] = [];
    let total = 0;
    let capped = false;
    for (const g of groups) {
        const size = g.end - g.start;
        if (total + size > MAX_IMAGE_BYTES) { capped = true; break; }
        total += size;
        const data = new Uint8Array(size);
        // File order, so that a record written later replaces an earlier one.
        for (const i of g.list.sort((a, b) => a - b)) data.set(chunks[i].data, chunks[i].addr - g.start);
        segments.push({ start: g.start, data });
    }
    return { segments, capped };
}

const HEX_PAIR = /^[0-9a-fA-F]+$/;

function hexBytes(s: string): Uint8Array | null {
    if (s.length % 2 !== 0 || !HEX_PAIR.test(s)) return null;
    const out = new Uint8Array(s.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
    return out;
}

function finish(
    format: MemImage['format'], chunks: Chunk[], records: number, bad: number, info: [string, string][],
    notes: string[], text?: string,
): MemImage {
    const { segments, capped } = buildSegments(chunks);
    if (capped) notes.push('imageCapped');
    const totalBytes = segments.reduce((s, g) => s + g.data.length, 0);
    return { format, segments, info, notes, bad, records, totalBytes, text };
}

/** Intel HEX: `:LLAAAATT<data>CC` records; types 00 data, 01 end, 02/04 extended address, 03/05 start address. */
function parseIhex(text: string, truncated: boolean): MemImage {
    const chunks: Chunk[] = [];
    const info: [string, string][] = [];
    const notes: string[] = [];
    let base = 0;
    let records = 0, bad = 0, eof = false;
    let entry: number | null = null;
    for (const raw of splitLines(text)) {
        const line = raw.trim();
        if (!line) continue;
        const b = line[0] === ':' ? hexBytes(line.slice(1)) : null;
        if (!b || b.length < 5 || b.length !== b[0] + 5) { bad++; continue; }
        records++;
        let sum = 0;
        for (const v of b) sum += v;
        if ((sum & 0xff) !== 0) bad++;
        const addr = (b[1] << 8) | b[2];
        switch (b[3]) {
            case 0:
                if (b[0] > 0) chunks.push({ addr: (base + addr) % 0x100000000, data: b.subarray(4, 4 + b[0]) });
                break;
            case 1: eof = true; break;
            case 2: if (b[0] === 2) base = ((b[4] << 8) | b[5]) * 16; break;
            case 4: if (b[0] === 2) base = ((b[4] << 8) | b[5]) * 0x10000; break;
            case 3: if (b[0] === 4) entry = (((b[4] << 8) | b[5]) * 16 + ((b[6] << 8) | b[7])) >>> 0; break;
            case 5: if (b[0] === 4) entry = ((b[4] << 24) | (b[5] << 16) | (b[6] << 8) | b[7]) >>> 0; break;
            default: bad++;
        }
        if (eof) break;
    }
    if (entry !== null) info.push(['entry', hex0x(entry, 8)]);
    info.push(['eofRecord', eof ? 'yes' : 'no']);
    if (!eof && !truncated) notes.push('noEof');
    if (truncated) notes.push('headOnly');
    return finish('ihex', chunks, records, bad, info, notes, text);
}

/** Motorola S-record: `S<type><count><address><data><checksum>`. */
function parseSrec(text: string, truncated: boolean): MemImage {
    const chunks: Chunk[] = [];
    const info: [string, string][] = [];
    const notes: string[] = [];
    let records = 0, bad = 0;
    let header = '';
    let entry: number | null = null;
    let declared: number | null = null;
    let dataRecords = 0;
    const ADDR_LEN: Record<string, number> = { 0: 2, 1: 2, 2: 3, 3: 4, 5: 2, 6: 3, 7: 4, 8: 3, 9: 2 };
    for (const raw of splitLines(text)) {
        const line = raw.trim();
        if (!line) continue;
        const kind = line[0] === 'S' || line[0] === 's' ? line[1] : '';
        const al = ADDR_LEN[kind];
        const b = al ? hexBytes(line.slice(2)) : null;
        if (!b || b.length < al + 2 || b.length !== b[0] + 1) { bad++; continue; }
        records++;
        let sum = 0;
        for (let i = 0; i < b.length - 1; i++) sum += b[i];
        if (((~sum) & 0xff) !== b[b.length - 1]) bad++;
        let addr = 0;
        for (let i = 0; i < al; i++) addr = addr * 256 + b[1 + i];
        const data = b.subarray(1 + al, b.length - 1);
        if (kind === '0') header = latin1Text(data).replace(/\0+$/, '');
        else if (kind === '1' || kind === '2' || kind === '3') {
            dataRecords++;
            if (data.length) chunks.push({ addr, data });
        } else if (kind === '5' || kind === '6') declared = addr;
        else if (kind === '7' || kind === '8' || kind === '9') entry = addr;
    }
    if (header) info.push(['header', header]);
    if (entry !== null) info.push(['entry', hex0x(entry, 8)]);
    if (declared !== null) info.push(['declaredCount', String(declared)]);
    if (declared !== null && declared !== dataRecords) notes.push('countMismatch');
    if (truncated) notes.push('headOnly');
    return finish('srec', chunks, records, bad, info, notes, text);
}

/** TI-TXT: `@address` starts a section, lines of hex bytes follow, `q` ends. */
function parseTiTxt(text: string, truncated: boolean): MemImage {
    const chunks: Chunk[] = [];
    const notes: string[] = [];
    let addr = 0, records = 0, bad = 0, ended = false;
    for (const raw of splitLines(text)) {
        const line = raw.trim();
        if (!line) continue;
        if (line[0] === 'q' || line[0] === 'Q') { ended = true; break; }
        if (line[0] === '@') {
            const a = parseInt(line.slice(1), 16);
            if (Number.isNaN(a)) bad++; else addr = a;
            records++;
            continue;
        }
        const b = hexBytes(line.replace(/\s+/g, ''));
        if (!b) { bad++; continue; }
        records++;
        chunks.push({ addr, data: b });
        addr += b.length;
    }
    if (!ended && !truncated) notes.push('noEnd');
    if (truncated) notes.push('headOnly');
    return finish('titxt', chunks, records, bad, [], notes, text);
}

const UF2_FAMILIES: Record<number, string> = {
    0x16573617: 'ATmega32',
    0x1851780a: 'SAMD21',
    0x1b57745f: 'nRF52',
    0x1c5f21b0: 'ESP32',
    0x1e1f432d: 'STM32L1',
    0x202e3a91: 'STM32L0',
    0x2abc77ec: 'LPC55',
    0x300f5633: 'STM32G0',
    0x4c71240a: 'STM32G4',
    0x4fb2d5bd: 'i.MX RT10xx',
    0x53b80f00: 'STM32F7',
    0x55114460: 'SAMD51',
    0x57755a57: 'STM32F4',
    0x5d1a0a2e: 'STM32F2',
    0x5ee21072: 'STM32F1',
    0x647824b6: 'STM32F0',
    0x6b846188: 'STM32F3',
    0x6db66082: 'STM32H7',
    0x70d16653: 'STM32WB',
    0x7eab61ed: 'ESP8266',
    0xada52840: 'nRF52840',
    0xbfdd4eee: 'ESP32-S2',
    0xc47e5767: 'ESP32-S3',
    0xd42ba06c: 'ESP32-C3',
    0xe48bff56: 'RP2040',
    0xe48bff57: 'RP2350 (absolute)',
    0xe48bff58: 'RP2350 (data)',
    0xe48bff59: 'RP2350 (Arm secure)',
    0xe48bff5a: 'RP2350 (RISC-V)',
    0xe48bff5b: 'RP2350 (Arm non-secure)',
};

const familyName = (id: number): string => UF2_FAMILIES[id] ?? hex0x(id, 8);

/** UF2: 512-byte blocks, each carrying up to 476 bytes for one target address. */
function parseUf2(bytes: Uint8Array, truncated: boolean): MemImage {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const chunks: Chunk[] = [];
    const blocks: Uf2Block[] = [];
    const families = new Map<number, number>();
    const notes: string[] = [];
    let bad = 0, declared = 0, notMain = 0, container = 0, records = 0;
    const count = Math.floor(bytes.length / 512);
    for (let i = 0; i < count; i++) {
        const o = i * 512;
        if (dv.getUint32(o, true) !== 0x0a324655 || dv.getUint32(o + 4, true) !== 0x9e5d5157 || dv.getUint32(o + 508, true) !== 0x0ab16f30) { bad++; continue; }
        records++;
        const flags = dv.getUint32(o + 8, true);
        const addr = dv.getUint32(o + 12, true);
        const size = dv.getUint32(o + 16, true);
        const no = dv.getUint32(o + 20, true);
        declared = dv.getUint32(o + 24, true);
        const field = dv.getUint32(o + 28, true);
        const family = flags & 0x2000 ? field : null;
        if (family !== null) families.set(family, (families.get(family) ?? 0) + 1);
        if (blocks.length < MAX_BLOCK_ROWS) blocks.push({ no, addr, size, flags, family: family !== null ? familyName(family) : '' });
        if (size > 476) { bad++; continue; }
        if (flags & 0x1) notMain++;
        if (flags & 0x1000) { container++; continue; }
        if (size > 0) chunks.push({ addr, data: bytes.subarray(o + 32, o + 32 + size) });
    }
    if (bytes.length % 512 !== 0 && !truncated) notes.push('uf2Tail');
    if (truncated) notes.push('headOnly');
    if (notMain) notes.push('uf2NotMain');
    if (container) notes.push('uf2Container');
    const info: [string, string][] = [['blocks', String(records)]];
    if (declared) info.push(['declaredBlocks', String(declared)]);
    if (families.size) info.push(['family', [...families.keys()].map(familyName).join(', ')]);
    const img = finish('uf2', chunks, records, bad, info, notes);
    img.blocks = blocks;
    return img;
}

/** A parse of the bytes by the file's extension. */
export function parseMemoryImage(bytes: Uint8Array, filename: string, truncated: boolean): MemImage {
    const ext = filename.toLowerCase().split('.').pop() ?? '';
    if (ext === 'uf2') return parseUf2(bytes, truncated);
    const text = latin1Text(bytes);
    if (ext === 'titxt') return parseTiTxt(text, truncated);
    if (/^s(19|28|37|rec)$/.test(ext)) return parseSrec(text, truncated);
    return parseIhex(text, truncated);
}

/** `.hex` is also a plain binary dump: take it when the file starts with an Intel HEX record. */
export function looksLikeIntelHex(head: Uint8Array): boolean {
    const text = latin1Text(head.subarray(0, 512));
    const line = splitLines(text).find(l => l.trim() !== '');
    return !!line && /^:[0-9a-fA-F]{10,}\s*$/.test(line) && line.trim().length % 2 === 1;
}
