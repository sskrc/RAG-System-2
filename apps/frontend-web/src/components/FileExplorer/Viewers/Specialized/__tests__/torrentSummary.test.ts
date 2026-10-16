import { describe, expect, it } from 'vitest';
import { summarizeTorrent } from '../torrentSummary';

// security-review-fixes-2026-10-10.md SD-81: the preview reads a .torrent without
// WebTorrent, which would connect to the trackers the file names.

const encoder = new TextEncoder();
type Bencodable = number | string | Uint8Array | Bencodable[] | { [key: string]: Bencodable };

const bencode = (value: Bencodable): Uint8Array => {
    if (typeof value === 'number') return encoder.encode(`i${value}e`);
    if (typeof value === 'string') return bencode(encoder.encode(value));
    if (value instanceof Uint8Array) return Uint8Array.from([...encoder.encode(`${value.length}:`), ...value]);
    if (Array.isArray(value)) return Uint8Array.from([108, ...value.flatMap((item) => [...bencode(item)]), 101]);
    const entries = Object.keys(value).sort().flatMap((key) => [...bencode(key), ...bencode(value[key])]);
    return Uint8Array.from([100, ...entries, 101]);
};

const PIECES = new Uint8Array(20);

describe('summarizeTorrent', () => {
    it('reads the name, hash, size, files and trackers of a single-file torrent', async () => {
        const torrent = bencode({
            announce: 'wss://tracker.example/announce',
            info: { name: 'sample.bin', 'piece length': 16384, pieces: PIECES, length: 1234 },
        });
        const summary = await summarizeTorrent(torrent);
        expect(summary.name).toBe('sample.bin');
        expect(summary.length).toBe(1234);
        expect(summary.infoHash).toMatch(/^[0-9a-f]{40}$/);
        expect(summary.files).toEqual([{ name: 'sample.bin', length: 1234 }]);
        expect(summary.announce).toEqual(['wss://tracker.example/announce']);
    });

    it('reads a multi-file torrent and its tracker list', async () => {
        const torrent = bencode({
            'announce-list': [['wss://a.example/x'], ['wss://b.example/y']],
            info: {
                name: 'dir',
                'piece length': 16384,
                pieces: PIECES,
                files: [
                    { length: 10, path: ['a.txt'] },
                    { length: 20, path: ['sub', 'b.txt'] },
                ],
            },
        });
        const summary = await summarizeTorrent(torrent);
        expect(summary.length).toBe(30);
        expect(summary.files.map((f) => f.length)).toEqual([10, 20]);
        expect(summary.announce).toEqual(expect.arrayContaining(['wss://a.example/x', 'wss://b.example/y']));
    });

    it('does not fetch anything for bytes that spell a URL or a magnet link', async () => {
        const original = globalThis.fetch;
        let fetched = 0;
        globalThis.fetch = (() => {
            fetched += 1;
            return Promise.reject(new Error('no network in this test'));
        }) as typeof fetch;
        try {
            for (const text of ['https://t.example/a.torrent', 'magnet:?xt=urn:btih:' + 'a'.repeat(40) + '&tr=wss://t.example']) {
                await expect(summarizeTorrent(encoder.encode(text))).rejects.toThrow();
            }
        } finally {
            globalThis.fetch = original;
        }
        expect(fetched).toBe(0);
    });
});
