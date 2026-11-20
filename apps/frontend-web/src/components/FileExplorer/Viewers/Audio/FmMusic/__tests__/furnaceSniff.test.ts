import { zlibSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { furnaceKind } from '../furnaceSniff';

// The same examples as the server's test (core/src/song_text.rs `a_furnace_or_deflemask_module_...`): the two sniffs must agree on which files are modules.

const ascii = (text: string): Uint8Array => Uint8Array.from(text, (c) => c.charCodeAt(0));
const join = (...parts: Uint8Array[]): Uint8Array => Uint8Array.from(parts.flatMap((part) => [...part]));
const fur = join(ascii('-Furnace module-'), Uint8Array.from([0xd2, 0, 0, 0]), new Uint8Array(300).fill(7));
const dmf = join(ascii('.DelekDefleMask.'), Uint8Array.from([24]), new Uint8Array(300).fill(1));
const older = join(ascii('Furnace-B module'), new Uint8Array(40).fill(1));

describe('furnaceKind', () => {
    it('reads the mark of a module, raw or unpacked from its zlib stream', () => {
        for (const [bytes, kind] of [[fur, 'fur'], [dmf, 'dmf'], [older, 'fur']] as const) {
            expect(furnaceKind(bytes), 'raw').toBe(kind);
            expect(furnaceKind(zlibSync(bytes)), 'zlib').toBe(kind);
        }
    });

    it('takes a stream cut after its first block starts, and refuses another module, a text, a damaged header and nothing', () => {
        const packed = zlibSync(fur);
        expect(furnaceKind(packed.subarray(0, 20))).toBe('fur');
        expect(furnaceKind(packed.subarray(0, 8))).toBeNull();
        expect(furnaceKind(zlibSync(ascii('DDMF\x0a X-Tracker module with a long enough name for sixteen bytes')))).toBeNull();
        expect(furnaceKind(zlibSync(new Uint8Array(15).fill(120)))).toBeNull();
        for (const other of [new Uint8Array(0), ascii('-Furnace module'), ascii('just some text, nothing more'), Uint8Array.from([0x78, 0x9c]), Uint8Array.from([0x78, 0x9d, 1, 2, 3]), new Uint8Array(64).fill(0xff)]) {
            expect(furnaceKind(other), String(other)).toBeNull();
        }
    });
});
