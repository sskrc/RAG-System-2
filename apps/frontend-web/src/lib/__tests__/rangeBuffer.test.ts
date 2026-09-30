import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchHead, openRangeBuffer } from '../rangeBuffer';
import { FAKE_CHUNK, serveFile } from './fakeRangeServer';

const pattern = (offset: number) => offset % 251;
const GiB = 2 ** 30;

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('fetchHead (PA-211)', () => {
    it('reads the head of a 4 GiB file with one Range request', async () => {
        const log = serveFile({ size: 4 * GiB, byteAt: pattern });
        const head = await fetchHead('/api/fs/files/x', 1024);
        expect(head.bytes.length).toBe(1024);
        expect(head.buffer.byteLength).toBe(1024);
        expect(head.bytes[300]).toBe(300 % 251);
        expect(head.totalBytes).toBe(4 * GiB);
        expect(head.truncated).toBe(true);
        expect(log).toEqual([{ range: 'bytes=0-1023', status: 206, served: 1024 }]);
    });

    it('reads a small file whole and says it is not cut', async () => {
        serveFile({ size: 100, byteAt: pattern });
        const head = await fetchHead('/api/fs/files/x', 1024);
        expect(head.bytes.length).toBe(100);
        expect(head.totalBytes).toBe(100);
        expect(head.truncated).toBe(false);
    });

    it('returns an empty head for an empty file (416)', async () => {
        serveFile({ size: 0, byteAt: pattern });
        const head = await fetchHead('/api/fs/files/x', 1024);
        expect(head.bytes.length).toBe(0);
        expect(head.totalBytes).toBe(0);
        expect(head.truncated).toBe(false);
    });

    it('stops reading a server that ignores Range', async () => {
        const limit = 256 * 1024;
        const log = serveFile({ size: 2 * GiB, byteAt: pattern, ignoreRange: true });
        const head = await fetchHead('/api/fs/files/x', limit);
        expect(head.bytes.length).toBe(limit);
        expect(head.totalBytes).toBe(2 * GiB); // from Content-Length
        expect(head.truncated).toBe(true);
        expect(log[0].served).toBeLessThanOrEqual(limit + 2 * FAKE_CHUNK);
    });
});

describe('openRangeBuffer (PA-188)', () => {
    it('knows the size from a one-byte probe and reads each slice by Range', async () => {
        const log = serveFile({ size: 3 * GiB, byteAt: pattern });
        const file = await openRangeBuffer('/api/fs/files/x');
        expect(file.byteLength).toBe(3 * GiB);
        const tail = new Uint8Array(await file.slice(3 * GiB - 8));
        expect(Array.from(tail)).toEqual(Array.from({ length: 8 }, (_, i) => pattern(3 * GiB - 8 + i)));
        const mid = new Uint8Array(await file.slice(1000, 1010));
        expect(mid[0]).toBe(pattern(1000));
        expect(log.map((r) => r.range)).toEqual(['bytes=0-0', `bytes=${3 * GiB - 8}-${3 * GiB - 1}`, 'bytes=1000-1009']);
        expect(log.reduce((sum, r) => sum + r.served, 0)).toBe(1 + 8 + 10);
    });

    it('clamps slices to the file and returns empty ones without a request', async () => {
        const log = serveFile({ size: 50, byteAt: pattern });
        const file = await openRangeBuffer('/api/fs/files/x');
        expect((await file.slice(40, 1000)).byteLength).toBe(10);
        expect((await file.slice(60, 70)).byteLength).toBe(0);
        expect(log).toHaveLength(2);
    });

    it('reads a slice from a server that ignores Range up to its end only', async () => {
        const log = serveFile({ size: GiB, byteAt: pattern, ignoreRange: true });
        const file = await openRangeBuffer('/api/fs/files/x');
        expect(file.byteLength).toBe(GiB);
        const bytes = new Uint8Array(await file.slice(100_000, 100_004));
        expect(bytes[0]).toBe(pattern(100_000));
        expect(log.every((r) => r.served <= 100_004 + 2 * FAKE_CHUNK)).toBe(true);
    });
});
