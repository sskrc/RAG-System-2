// ROM and disc-image headers of the consoles that have no emulator core here: Atari 2600, 7800, Lynx,
// PC Engine, ColecoVision, Vectrex, the MSX and Amiga `.rom` files, and PSP's compressed ISO. A header
// says the title, the sizes, the entry points; for the consoles that have no header (2600, PC Engine)
// the sizes and the vectors the CPU starts from are what is shown.

import { cstr, fail, hex, hasMagic, sizeText, view, type Io } from '../gameAsset/binary';
import { kv, table } from '../gameAsset/report';
import type { GameReport } from './types';

const printable = (b: Uint8Array): string => {
    let out = '';
    for (const c of b) {
        if (c === 0 || c === 0x80) break;
        out += c >= 0x20 && c < 0x7f ? String.fromCharCode(c) : ' ';
    }
    return out.replace(/\s+/g, ' ').trim();
};
const addr = (n: number): string => `$${hex(n, 4)}`;

// ---- Atari 2600 (no header) ------------------------------------------------

const A26_SCHEMES: Record<number, string> = {
    2048: '2K, no bank switching', 4096: '4K, no bank switching', 8192: '8K (F8)', 12288: '12K (FA)', 16384: '16K (F6)', 32768: '32K (F4)', 65536: '64K (EF)', 8448: 'Supercharger tape',
};

export async function describeAtari2600(io: Io): Promise<GameReport> {
    if (io.size < 256 || io.size > 0x20000) fail('not an Atari 2600 ROM (size)');
    const bank = Math.min(io.size, 4096);
    const tail = await io.read(io.size - 4, io.size);
    const d = view(tail);
    const reset = d.getUint16(0, true), irq = d.getUint16(2, true);
    if ((reset & 0x1000) === 0) fail('the reset vector is not in cartridge space');
    return {
        summary: `Atari 2600 · ${sizeText(io.size)}`,
        sections: [kv(undefined, [['system', 'Atari 2600'], ['file size', sizeText(io.size)], ['bank scheme (by size)', A26_SCHEMES[io.size] ?? 'unknown size'], ['banks', Math.max(1, io.size / bank)], ['reset vector (last bank)', addr(reset)], ['IRQ / BRK vector', addr(irq)]])],
    };
}

// ---- Atari 7800 (A78 header, 128 bytes) --------------------------------------

const A78_CONTROLLERS = ['none', '7800 joystick', 'light gun', 'paddle', 'trak-ball', '2600 joystick', '2600 driving', '2600 keypad', 'ST mouse', 'Amiga mouse', 'AtariVox', 'SaveKey'];

export async function describeAtari7800(io: Io): Promise<GameReport> {
    const h = await io.read(0, 128);
    if (h.length < 128 || !hasMagic(h, 'ATARI7800', 1)) fail('no A78 header');
    const d = view(h);
    const title = cstr(h, 17, 32);
    const type = d.getUint16(53);
    const flags = ['POKEY at $4000', 'SuperGame bank switching', 'RAM at $4000', 'ROM at $4000', 'bank 6 at $4000', 'banked RAM', 'POKEY at $450', 'extra 2600-style hardware']
        .filter((_, i) => (type >> i) & 1);
    return {
        summary: `${title || 'Atari 7800'} · ${sizeText(io.size)}`,
        sections: [kv(undefined, [
            ['title', title], ['header version', h[0]], ['ROM size', sizeText(d.getUint32(49))], ['file size', sizeText(io.size)],
            ['cartridge type', `$${hex(type, 4)}${flags.length ? ` (${flags.join(', ')})` : ''}`],
            ['controller 1', A78_CONTROLLERS[h[55]] ?? `code ${h[55]}`], ['controller 2', A78_CONTROLLERS[h[56]] ?? `code ${h[56]}`],
            ['TV', h[57] === 0 ? 'NTSC' : h[57] === 1 ? 'PAL' : `code ${h[57]}`],
        ])],
    };
}

// ---- Atari Lynx (LYNX header, 64 bytes) ---------------------------------------

export async function describeLynx(io: Io): Promise<GameReport> {
    const h = await io.read(0, 64);
    if (h.length < 64 || !hasMagic(h, 'LYNX')) fail('no Lynx header');
    const d = view(h);
    const name = cstr(h, 10, 32);
    const rotation = ['none', 'left', 'right'][h[58]] ?? `code ${h[58]}`;
    return {
        summary: `${name || 'Atari Lynx'} · ${sizeText(io.size)}`,
        sections: [kv(undefined, [
            ['title', name], ['manufacturer', cstr(h, 42, 16)], ['version', d.getUint16(8, true)], ['bank 0 page size', d.getUint16(4, true)], ['bank 1 page size', d.getUint16(6, true)],
            ['rotation', rotation], ['EEPROM', h[60]], ['file size', sizeText(io.size)],
        ])],
    };
}

// ---- PC Engine / TurboGrafx-16 (no header, an optional 512-byte copier header) -

const PCE_VECTORS: [string, number][] = [['IRQ2 / BRK', 0x1ff6], ['IRQ1 (VDC)', 0x1ff8], ['timer', 0x1ffa], ['NMI', 0x1ffc], ['reset', 0x1ffe]];

export async function describePcEngine(io: Io): Promise<GameReport> {
    const skip = io.size % 8192 === 512 ? 512 : 0;
    const rom = io.size - skip;
    if (rom < 8192 || rom > 0x100000 + 0x200000) fail('not a PC Engine ROM (size)');
    const t = await io.read(skip + 0x1ff6, skip + 0x2000);
    const d = view(t);
    const rows: [string, string][] = PCE_VECTORS.map(([name, at]) => [name, addr(d.getUint16(at - 0x1ff6, true))]);
    if (d.getUint16(8, true) < 0xe000) fail('the reset vector is not in the HuCard range');
    return {
        summary: `PC Engine · ${sizeText(rom)}`,
        sections: [kv(undefined, [['system', 'PC Engine / TurboGrafx-16'], ['ROM size', sizeText(rom)], ['8 KB banks', rom / 8192], ['copier header', skip ? '512 bytes' : 'none'], ['mapper (by size)', rom === 0x60000 ? 'Street Fighter II (banked)' : 'standard HuCard']]), table('vectors (first bank)', ['vector', 'address'], rows)],
    };
}

// ---- ColecoVision ----------------------------------------------------------

export async function describeColeco(io: Io): Promise<GameReport> {
    const h = await io.read(0, 0x70);
    const d = view(h);
    const mark = (h[0] << 8) | h[1];
    if (mark !== 0xaa55 && mark !== 0x55aa) fail('no ColecoVision header');
    const title = printable(h.subarray(0x24, 0x70));
    return {
        summary: `${title || 'ColecoVision'} · ${sizeText(io.size)}`,
        sections: [kv(undefined, [
            ['title screen', mark === 0xaa55 ? 'shown (AA 55)' : 'skipped (55 AA)'], ['title text', title], ['start address', addr(d.getUint16(0x0a, true))],
            ['sprite name table', addr(d.getUint16(2, true))], ['controller map', addr(d.getUint16(8, true))], ['file size', sizeText(io.size)],
        ])],
    };
}

// ---- Vectrex ---------------------------------------------------------------

export async function describeVectrex(io: Io): Promise<GameReport> {
    const h = await io.read(0, 96);
    if (!hasMagic(h, 'g GCE')) fail('no Vectrex header');
    const d = view(h);
    const copyright = cstr(h, 0, h.indexOf(0x80) < 0 ? 16 : h.indexOf(0x80));
    const end = h.indexOf(0x80, 17);
    const title = printable(h.subarray(17, end < 0 ? h.length : end));
    const signed = (n: number): number => (n > 127 ? n - 256 : n);
    return {
        summary: `${title || 'Vectrex'} · ${sizeText(io.size)}`,
        sections: [kv(undefined, [
            ['title', title], ['copyright', copyright], ['music', addr(d.getUint16(11))], ['title size (h x w)', `${signed(h[13])} x ${signed(h[14])}`], ['file size', sizeText(io.size)],
        ])],
    };
}

// ---- `.rom`: an MSX cartridge or an Amiga Kickstart ----------------------------

const msxHeaderAt = (h: Uint8Array, at: number): boolean => (hasMagic(h, 'AB', at) || hasMagic(h, 'CD', at)) && at + 10 <= h.length;

export async function describeRomImage(io: Io): Promise<GameReport> {
    const h = await io.read(0, 0x4010);
    const d = view(h);
    if (h.length >= 16 && d.getUint16(2) === 0x4ef9 && (d.getUint16(0) === 0x1111 || d.getUint16(0) === 0x1114)) {
        return {
            summary: `Amiga Kickstart ${d.getUint16(12)}.${d.getUint16(14)} · ${sizeText(io.size)}`,
            sections: [kv(undefined, [['system', 'Amiga Kickstart ROM'], ['version', `${d.getUint16(12)}.${d.getUint16(14)}`], ['file size', sizeText(io.size)]])],
        };
    }
    const at = msxHeaderAt(h, 0) ? 0 : msxHeaderAt(h, 0x4000) ? 0x4000 : -1;
    if (at < 0) return fail('not an MSX or Amiga ROM');
    const word = (n: number): string => { const v = d.getUint16(at + n, true); return v ? addr(v) : '-'; };
    return {
        summary: `MSX ROM · ${sizeText(io.size)}`,
        sections: [kv(undefined, [['system', 'MSX cartridge'], ['signature', `${String.fromCharCode(h[at], h[at + 1])} at $${hex(at, 4)}`], ['INIT', word(2)], ['STATEMENT (BASIC)', word(4)], ['DEVICE', word(6)], ['TEXT (BASIC program)', word(8)], ['file size', sizeText(io.size)]])],
    };
}
