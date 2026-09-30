// The x86 disassembly of BinaryPreview: where the code of a PE file starts, and
// the Capstone loop that lists it.
//
// Addresses are bigint. A 64-bit image sits above 4 GiB (0x140000000 is the
// default ImageBase), and capstone-js 3.0.5 passes only the low 32 bits of the
// start address to cs_disasm (the high half is a literal 0 in its wrapper) and
// reads each instruction's address back as a signed 32-bit number. So the loop
// hands Capstone the low half, keeps the high half aside, and puts it back on
// every address it prints and every direct branch target (PA-271). Shown as is,
// 0x140001000 read 0x40001000 and `call 0x140001234` read `call 0x40001234`.

export type PeArch = 'x86' | 'x64' | 'arm' | 'arm64' | 'unknown';

export interface DisasmTarget {
    arch: PeArch;
    data: Uint8Array;
    startAddress: bigint;
    label: string;
}

export interface CapstoneInstruction {
    address: number;
    bytes: number[];
    mnemonic: string;
    op_str: string;
}

export interface CapstoneInstance {
    disasm: (chunk: Uint8Array, address: number, count: number) => CapstoneInstruction[];
    close?: () => void;
}

export interface CapstoneModuleShape {
    Capstone?: new (arch: number, mode: number) => CapstoneInstance;
    ARCH_X86: number;
    MODE_32: number;
    MODE_64: number;
    default?: CapstoneModuleShape;
}

const readU16 = (buf: Uint8Array, off: number): number => {
    if (off + 2 > buf.length) return 0;
    return buf[off] | (buf[off + 1] << 8);
};

export const readU32 = (buf: Uint8Array, off: number): number => {
    if (off + 4 > buf.length) return 0;
    return (buf[off]) | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24);
};

const readU64 = (buf: Uint8Array, off: number): bigint => {
    if (off + 8 > buf.length) return 0n;
    const lo = readU32(buf, off) >>> 0;
    const hi = readU32(buf, off + 4) >>> 0;
    return (BigInt(hi) << 32n) | BigInt(lo);
};

const mapMachineToArch = (machine: number): PeArch => {
    if (machine === 0x014c) return 'x86';
    if (machine === 0x8664) return 'x64';
    if (machine === 0x01c0) return 'arm';
    if (machine === 0xaa64) return 'arm64';
    return 'unknown';
};

export const parsePeDisasmTarget = (buf: Uint8Array): DisasmTarget | null => {
    if (buf.length < 0x40 || buf[0] !== 0x4d || buf[1] !== 0x5a) return null; // MZ

    const peOff = readU32(buf, 0x3c);
    if (!peOff || peOff + 24 > buf.length) return null;
    if (buf[peOff] !== 0x50 || buf[peOff + 1] !== 0x45 || buf[peOff + 2] !== 0x00 || buf[peOff + 3] !== 0x00) return null; // PE\0\0

    const machine = readU16(buf, peOff + 4);
    const numberOfSections = readU16(buf, peOff + 6);
    const sizeOfOptionalHeader = readU16(buf, peOff + 20);
    const optionalOff = peOff + 24;
    const sectionTableOff = optionalOff + sizeOfOptionalHeader;
    if (sectionTableOff + numberOfSections * 40 > buf.length) return null;

    const magic = readU16(buf, optionalOff);
    const addressOfEntryPoint = readU32(buf, optionalOff + 16) >>> 0;
    const imageBase = magic === 0x20b
        ? readU64(buf, optionalOff + 24)
        : BigInt(readU32(buf, optionalOff + 28) >>> 0);

    type Section = {
        name: string;
        virtualAddress: number;
        virtualSize: number;
        rawSize: number;
        rawPtr: number;
        executable: boolean;
    };

    const sections: Section[] = [];
    for (let i = 0; i < numberOfSections; i++) {
        const base = sectionTableOff + i * 40;
        const nameBytes = buf.slice(base, base + 8);
        const nullTerm = nameBytes.indexOf(0);
        const name = new TextDecoder().decode(nullTerm >= 0 ? nameBytes.slice(0, nullTerm) : nameBytes).trim();
        const virtualSize = readU32(buf, base + 8) >>> 0;
        const virtualAddress = readU32(buf, base + 12) >>> 0;
        const rawSize = readU32(buf, base + 16) >>> 0;
        const rawPtr = readU32(buf, base + 20) >>> 0;
        const characteristics = readU32(buf, base + 36) >>> 0;
        const executable = (characteristics & 0x20000000) !== 0;

        if (rawSize > 0 && rawPtr < buf.length) {
            sections.push({ name, virtualAddress, virtualSize, rawSize, rawPtr, executable });
        }
    }

    if (!sections.length) return null;

    const containsEntry = (s: Section) => {
        const span = Math.max(s.virtualSize, s.rawSize);
        return addressOfEntryPoint >= s.virtualAddress && addressOfEntryPoint < (s.virtualAddress + span);
    };

    const picked = sections.find(s => s.executable && containsEntry(s))
        || sections.find(s => s.executable && s.name.toLowerCase() === '.text')
        || sections.find(s => s.executable)
        || sections[0];

    let sectionOffset = picked.rawPtr;
    let sectionAddress = picked.virtualAddress;
    if (containsEntry(picked)) {
        const delta = addressOfEntryPoint - picked.virtualAddress;
        sectionOffset = picked.rawPtr + delta;
        sectionAddress = addressOfEntryPoint;
    }

    const sectionEnd = Math.min(buf.length, picked.rawPtr + picked.rawSize);
    if (sectionOffset >= sectionEnd) return null;

    const label = `PE ${mapMachineToArch(machine)} / section ${picked.name || '(unnamed)'} / RVA 0x${sectionAddress.toString(16)}`;
    return {
        arch: mapMachineToArch(machine),
        data: buf.slice(sectionOffset, sectionEnd),
        // The virtual address wraps at 32 bits in a 32-bit image, at 64 in a 64-bit one.
        startAddress: (imageBase + BigInt(sectionAddress)) & (magic === 0x20b ? U64_MASK : U32_MASK),
        label,
    };
};

export const makeCapstone = (capstoneModule: CapstoneModuleShape, arch: PeArch): CapstoneInstance => {
    const Capstone = capstoneModule.Capstone;
    if (!Capstone) throw new Error('Capstone class not found in module');

    if (arch === 'x86') return new Capstone(capstoneModule.ARCH_X86, capstoneModule.MODE_32);
    if (arch === 'x64') return new Capstone(capstoneModule.ARCH_X86, capstoneModule.MODE_64);
    return new Capstone(capstoneModule.ARCH_X86, capstoneModule.MODE_64);
};

const U32_MASK = 0xffffffffn;
const U64_MASK = 0xffffffffffffffffn;

const hex = (address: bigint) => address.toString(16).padStart(8, '0');

/** Direct branches, whose only operand Capstone prints as the absolute target. */
const BRANCH_MNEMONIC = /(^|\s)(call|j[a-z]+|loop[a-z]*|xbegin)$/;
const IMMEDIATE_OPERAND = /^(0x[0-9a-f]+|\d+)$/;

export interface Disassembly {
    text: string;
    /** Bytes of `data` consumed. */
    offset: number;
    /** Lines written (instructions and undecodable bytes). */
    count: number;
}

/**
 * Lists up to `maxLines` instructions of `data`, which is loaded at
 * `startAddress`. A byte Capstone cannot decode is written as `.byte`.
 */
export function disassembleX86(
    cs: CapstoneInstance,
    data: Uint8Array,
    startAddress: bigint,
    maxLines: number,
    shouldStop: () => boolean = () => false,
): Disassembly {
    let text = '';
    let offset = 0;
    let count = 0;

    while (offset < data.length && count < maxLines) {
        const chunkSize = Math.min(128, data.length - offset);
        const chunk = data.slice(offset, offset + chunkSize);
        const at = (startAddress + BigInt(offset)) & U64_MASK;
        const high = at >> 32n;
        const low = Number(at & U32_MASK);

        let instructions: CapstoneInstruction[] = [];
        try {
            instructions = cs.disasm(chunk, low, 0);
        } catch {
            // This is expected when encountering non-executable regions (headers, data, etc.)
            // Our fallback logic below handles this by displaying as .byte
            instructions = [];
        }

        if (instructions && instructions.length > 0) {
            for (let i = 0; i < instructions.length; i++) {
                if (count >= maxLines) break;
                const insn = instructions[i];
                // The chunk can cross a 4 GiB boundary: the low half then wraps
                // below where the chunk started.
                const insnLow = insn.address >>> 0;
                const insnHigh = insnLow < low ? high + 1n : high;
                const address = ((insnHigh << 32n) | BigInt(insnLow)) & U64_MASK;
                let operands = insn.op_str;
                if (high !== 0n && BRANCH_MNEMONIC.test(insn.mnemonic) && IMMEDIATE_OPERAND.test(operands)) {
                    // Capstone computed the target from the low half; the
                    // difference is exactly the high half it never saw.
                    operands = `0x${((BigInt(operands) + (high << 32n)) & U64_MASK).toString(16)}`;
                }
                const bytesStr = insn.bytes.map((b: number) => b.toString(16).padStart(2, '0')).join(' ').padEnd(20, ' ');
                text += `${hex(address)}:  ${bytesStr}  ${insn.mnemonic.padEnd(8, ' ')}${operands}\n`;
                offset += insn.bytes.length;
                count++;
            }
        } else {
            const byte = data[offset].toString(16).padStart(2, '0');
            text += `${hex(at)}:  ${byte.padEnd(20, ' ')}  .byte 0x${byte}\n`;
            offset += 1;
            count++;
        }

        if (shouldStop()) break;
    }

    return { text, offset, count };
}
