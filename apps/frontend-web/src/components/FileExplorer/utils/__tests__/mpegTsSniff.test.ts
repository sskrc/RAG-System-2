import { describe, expect, it } from 'vitest';
import { MPEG_TS_SNIFF_BYTES, isMpegTsHead } from '../mpegTsSniff';

const stream = (size: number, lead: number, packets = 4) => {
    const out = new Uint8Array(size * packets);
    for (let p = 0; p < packets; p++) {
        out.fill(0xff, p * size, (p + 1) * size);
        out[p * size + lead] = 0x47;
        if (lead) out.fill(0x12, p * size, p * size + lead);
    }
    return out.subarray(0, MPEG_TS_SNIFF_BYTES);
};

describe('isMpegTsHead (PA-319)', () => {
    it('recognises 188-, 192- and 204-byte packet streams', () => {
        expect(isMpegTsHead(stream(188, 0))).toBe(true);
        expect(isMpegTsHead(stream(192, 4))).toBe(true);
        expect(isMpegTsHead(stream(204, 0))).toBe(true);
    });

    it('says no to TypeScript, even one that starts with G', () => {
        const source = new TextEncoder().encode(
            "GET = 'x';\nexport const greet = (name: string): string => `Hello, ${name}`;\n".repeat(20),
        ).subarray(0, MPEG_TS_SNIFF_BYTES);
        expect(isMpegTsHead(source)).toBe(false);
    });

    it('needs at least two packets', () => {
        expect(isMpegTsHead(new Uint8Array([0x47, 0, 0]))).toBe(false);
        expect(isMpegTsHead(new Uint8Array(0))).toBe(false);
        expect(isMpegTsHead(stream(188, 0, 2).subarray(0, 189))).toBe(true);
    });
});
