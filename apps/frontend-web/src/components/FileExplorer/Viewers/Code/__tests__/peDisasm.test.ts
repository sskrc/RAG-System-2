import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { disassembleX86, makeCapstone, parsePeDisasmTarget, type CapstoneModuleShape } from '../peDisasm';

// The same build the viewer loads (vite.config.ts aliases the package to it).
const capstone = createRequire(import.meta.url)('@alexaltea/capstone-js/dist/capstone.min.js') as CapstoneModuleShape;

/** A PE with one executable section at RVA 0x1000 holding `code`, the entry point at its start. */
function pe(opts: { pe64: boolean; imageBase: bigint; code: number[] }): Uint8Array {
    const buf = new Uint8Array(0x400).fill(0x90);
    const dv = new DataView(buf.buffer);
    buf.set([0x4d, 0x5a]);
    dv.setUint32(0x3c, 0x40, true);
    buf.set([0x50, 0x45, 0, 0], 0x40);
    dv.setUint16(0x44, opts.pe64 ? 0x8664 : 0x014c, true);
    dv.setUint16(0x46, 1, true); // sections
    const optionalSize = opts.pe64 ? 0xf0 : 0xe0;
    dv.setUint16(0x54, optionalSize, true);
    const optional = 0x58;
    dv.setUint16(optional, opts.pe64 ? 0x20b : 0x10b, true);
    dv.setUint32(optional + 16, 0x1000, true); // AddressOfEntryPoint
    if (opts.pe64) dv.setBigUint64(optional + 24, opts.imageBase, true);
    else dv.setUint32(optional + 28, Number(opts.imageBase), true);
    const section = optional + optionalSize;
    buf.set([...'.text'].map(c => c.charCodeAt(0)), section);
    dv.setUint32(section + 8, 0x100, true); // VirtualSize
    dv.setUint32(section + 12, 0x1000, true); // VirtualAddress
    dv.setUint32(section + 16, 0x200, true); // SizeOfRawData
    dv.setUint32(section + 20, 0x200, true); // PointerToRawData
    dv.setUint32(section + 36, 0x60000020, true); // code, execute, read
    buf.set(opts.code, 0x200);
    return buf;
}

// call $-0x0b ; jmp $+4 ; mov rax, [rip+0x10] (a 32-bit image reads the last as dec eax + mov)
const CODE = [0xe8, 0xf0, 0xff, 0xff, 0xff, 0xeb, 0x02, 0x48, 0x8b, 0x05, 0x10, 0x00, 0x00, 0x00];

const listing = (buf: Uint8Array, lines: number) => {
    const target = parsePeDisasmTarget(buf)!;
    const cs = makeCapstone(capstone, target.arch);
    try {
        return { target, lines: disassembleX86(cs, target.data, target.startAddress, lines).text.trim().split('\n') };
    } finally {
        cs.close?.();
    }
};

describe('PE disassembly addresses (PA-271)', () => {
    it('keeps the high half of a 64-bit image base, on addresses and branch targets', () => {
        const { target, lines } = listing(pe({ pe64: true, imageBase: 0x140000000n, code: CODE }), 3);
        expect(target.startAddress).toBe(0x140001000n);
        expect(lines[0]).toMatch(/^140001000: {2}e8 f0 ff ff ff\s+call {4}0x140000ff5$/);
        expect(lines[1]).toMatch(/^140001005: {2}eb 02\s+jmp {5}0x140001009$/);
        // A RIP-relative operand is a displacement, not an address: left alone.
        expect(lines[2]).toMatch(/^140001007: .*mov {5}rax, qword ptr \[rip \+ 0x10\]$/);
    });

    it('reads an image base past 2^53 exactly', () => {
        const { target, lines } = listing(pe({ pe64: true, imageBase: 0xfffff80000000000n, code: CODE }), 1);
        expect(target.startAddress).toBe(0xfffff80000001000n);
        expect(lines[0]).toMatch(/^fffff80000001000: .*call {4}0xfffff80000000ff5$/);
    });

    it('leaves a 32-bit image as it was', () => {
        const { lines } = listing(pe({ pe64: false, imageBase: 0x400000n, code: CODE }), 2);
        expect(lines[0]).toMatch(/^00401000: .*call {4}0x400ff5$/);
        expect(lines[1]).toMatch(/^00401005: .*jmp {5}0x401009$/);
    });

    it('carries into the high half when a chunk crosses a 4 GiB boundary', () => {
        const cs = makeCapstone(capstone, 'x64');
        try {
            const text = disassembleX86(cs, new Uint8Array(16).fill(0x90), 0x1fffffff8n, 16).text;
            const addresses = text.trim().split('\n').map(line => line.split(':')[0]);
            expect(addresses[0]).toBe('1fffffff8');
            expect(addresses[7]).toBe('1ffffffff');
            expect(addresses[8]).toBe('200000000');
            expect(addresses[15]).toBe('200000007');
        } finally {
            cs.close?.();
        }
    });
});
