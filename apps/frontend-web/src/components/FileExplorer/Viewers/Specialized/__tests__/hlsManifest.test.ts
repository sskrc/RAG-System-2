import { describe, expect, it } from 'vitest';
import { rewriteManifest } from '../hlsManifest';

// security-review-2026-10-07.md SC-67: hls.js loads what a manifest names as
// soon as it is given the manifest, so nothing on another server stays in it.

const resolveLocation = (location: string) => `/api/fs/files/base/relative?path=${encodeURIComponent(location)}`;
const noNested = async () => null;

describe('rewriteManifest', () => {
    it('points sibling segments at the app and leaves nothing on another server', async () => {
        const manifest = [
            '#EXTM3U',
            '#EXT-X-TARGETDURATION:6',
            '#EXT-X-KEY:METHOD=AES-128,URI="https://t.example/key"',
            '#EXTINF:6.0,',
            'segments/0001.ts',
            '#EXTINF:6.0,',
            'https://t.example/0002.ts',
            '#EXTINF:6.0,',
            'data:video/mp2t;base64,AAAA',
            '#EXT-X-ENDLIST',
        ].join('\n');
        const out = await rewriteManifest(manifest, resolveLocation, noNested, [], 0);
        expect(out).not.toContain('t.example');
        expect(out).toContain('#EXT-X-KEY:METHOD=AES-128,URI="data:,"');
        expect(out).toContain(resolveLocation('segments/0001.ts'));
        expect(out).toContain('data:video/mp2t;base64,AAAA');
        // The shape stays: every segment line is still there.
        expect(out.split('\n')).toHaveLength(manifest.split('\n').length);
    });

    it('does not fetch a variant playlist on another server', async () => {
        const fetched: string[] = [];
        const out = await rewriteManifest(
            '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://t.example/low.m3u8',
            resolveLocation,
            async (location) => {
                fetched.push(location);
                return null;
            },
            [],
            0,
        );
        expect(fetched).toEqual([]);
        expect(out.split('\n').at(-1)).toBe('data:,');
    });
});
