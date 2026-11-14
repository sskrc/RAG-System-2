import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { sha256Hex } from '../sha256';

const reference = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

describe('sha256Hex', () => {
    it('gives the published values for the standard messages', () => {
        expect(sha256Hex(new Uint8Array())).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
        expect(sha256Hex(new TextEncoder().encode('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
        expect(sha256Hex(new TextEncoder().encode('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'))).toBe('248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
    });

    it('agrees with Node on lengths around the block edges and on 8192 bytes', () => {
        for (const length of [1, 54, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 8191, 8192, 8193, 100000]) {
            const bytes = Uint8Array.from({ length }, (_, i) => (i * 31 + length) & 0xff);
            expect(sha256Hex(bytes), `${length}`).toBe(reference(bytes));
        }
    });

    it('does not change its input, and tells one byte\'s difference', () => {
        const bytes = Uint8Array.from({ length: 200 }, (_, i) => i);
        const before = Array.from(bytes);
        const first = sha256Hex(bytes);
        expect(Array.from(bytes)).toEqual(before);
        bytes[100] ^= 1;
        expect(sha256Hex(bytes)).not.toBe(first);
    });
});
