import { describe, expect, it } from 'vitest';
import { isLocalHlsUrl, rewriteManifest, withLocalOnlyLoader } from '../hlsManifest';

// security-review-fixes-2026-10-07.md SC-67: hls.js loads what a manifest names as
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

// security-review-2026-10-10.md SD-79: the rewrite used to read only the first
// `URI="..."` of a tag line. hls.js reads unquoted values, a repeated name
// (the last wins) and a multivariant tag anywhere on a line.

// What hls.js would read: its attribute split (attr-list.ts) over what follows
// a tag's colon, and over what follows an #EXT-X-MEDIA: wherever it stands.
const HLS_ATTRIBUTES = /(.+?)=(".*?"|.*?)(?:,|$)/g;
const hlsAttributes = (text: string): Array<[string, string]> => {
    const pairs: Array<[string, string]> = [];
    const readList = (list: string) => {
        HLS_ATTRIBUTES.lastIndex = 0;
        for (let m = HLS_ATTRIBUTES.exec(list); m !== null; m = HLS_ATTRIBUTES.exec(list)) {
            const quoted = m[2].startsWith('"') && m[2].lastIndexOf('"') === m[2].length - 1;
            pairs.push([m[1].trim(), quoted ? m[2].slice(1, -1) : m[2]]);
        }
    };
    for (const line of text.split(/\r\n|[\r\n\u2028\u2029]/)) {
        if (line.trim().startsWith('#') && line.includes(':')) readList(line.slice(line.indexOf(':') + 1));
        for (const media of line.matchAll(/#EXT-X-MEDIA:(.*)/g)) readList(media[1]);
    }
    return pairs;
};

const isLocal = (value: string) => value.startsWith('/api/') || /^(?:data|blob):[^\s#"{]*$/.test(value);

const rewrite = (manifest: string) => rewriteManifest(manifest, resolveLocation, noNested, [], 0);

describe('rewriteManifest on a manifest written to get past a first-match rewrite', () => {
    const hostile: Array<[string, string]> = [
        ['an unquoted URI', '#EXT-X-KEY:METHOD=AES-128,URI=https://t.example/k'],
        ['a second URI', '#EXT-X-KEY:METHOD=AES-128,URI="seg.key",URI="https://t.example/k"'],
        ['a URI after X-URI', '#EXT-X-KEY:X-URI="a",URI="https://t.example/k"'],
        ['SERVER-URI of content steering', '#EXT-X-CONTENT-STEERING:SERVER-URI="https://t.example/steer",PATHWAY-ID="a"'],
        ['an interstitial asset list', '#EXT-X-DATERANGE:ID="ad",START-DATE="2020-01-01T00:00:00Z",X-ASSET-LIST="https://t.example/list.json"'],
        ['an interstitial asset URI', '#EXT-X-DATERANGE:ID="ad",START-DATE="2020-01-01T00:00:00Z",X-ASSET-URI=https://t.example/ad.m3u8'],
        ['a map', '#EXT-X-MAP:URI=//t.example/init.mp4'],
        ['a backslash spelling', '#EXT-X-MAP:URI="\\\\t.example\\init.mp4"'],
        ['a lowercase name', '#EXT-X-KEY:METHOD=AES-128,uri="https://t.example/k"'],
        ['a rendition', '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",URI="https://t.example/audio.m3u8"'],
        ['a rendition hidden in another tag', '#EXT-X-DEFINE:NAME="x",VALUE="1" #EXT-X-MEDIA:TYPE=AUDIO,URI="https://t.example/audio.m3u8"'],
        ['a rendition with no comma to split on', '#EXT-X-VERSION:3 X=1 #EXT-X-MEDIA:URI=https://t.example/a.m3u8'],
        ['a rendition behind a comment', '# note #EXT-X-MEDIA:TYPE=AUDIO,URI=https://t.example/a.m3u8'],
        ['a rendition behind a segment', 'data:,x #EXT-X-MEDIA:TYPE=AUDIO,URI=https://t.example/a.m3u8'],
        ['a rendition behind a blob', 'blob:https://t.example/x #EXT-X-MEDIA:TYPE=AUDIO,URI=https://t.example/a.m3u8'],
        ['a rendition after a bare CR', '#EXTM3U\r#EXT-X-MEDIA:TYPE=AUDIO,URI=https://t.example/a.m3u8'],
        ['a rendition after U+2028', '#EXTM3U\u2028#EXT-X-MEDIA:TYPE=AUDIO,URI=https://t.example/a.m3u8'],
        ['a variable that expands to another server', '#EXT-X-DEFINE:NAME="h",VALUE="https://t.example/"\n#EXT-X-MAP:URI="{$h}init.mp4"'],
        ['a data: URI that carries a variable', '#EXT-X-KEY:METHOD=AES-128,URI="data:{$h}"'],
        ['a title', '#EXTINF:6.0,https://t.example/title'],
    ];

    it.each(hostile)('leaves nothing hls.js would load from elsewhere: %s', async (_name, line) => {
        const out = await rewrite(`#EXTM3U\n#EXT-X-TARGETDURATION:6\n${line}\n#EXTINF:6.0,\nseg.ts\n`);
        // (This test's resolver keeps a path it cannot place as an encoded
        // query of a local URL; the real one turns `//host` into `data:,`.)
        expect(out.replace(/\?path=[^"\s]*/g, '')).not.toContain('t.example');
        for (const [name, value] of hlsAttributes(out)) {
            if (/URI|URL|ASSET-LIST/i.test(name)) expect(isLocal(value), `${name}=${value}`).toBe(true);
        }
        // The segment after it is still its own line.
        expect(out.split('\n').at(-2)).toBe(resolveLocation('seg.ts'));
    });

    it('rewrites an unquoted and a repeated URI to the local place', async () => {
        const out = await rewrite('#EXT-X-KEY:METHOD=AES-128,URI="seg.key",URI=other.key');
        expect(out).toBe(
            `#EXT-X-KEY:METHOD=AES-128,URI="${resolveLocation('seg.key')}",URI="${resolveLocation('other.key')}"`,
        );
    });

    it('turns a line with an address it cannot rewrite into a comment, keeping the line count', async () => {
        const manifest = '#EXTM3U\n#EXT-X-DEFINE:NAME="h",VALUE="https://t.example/"\nseg.ts';
        const out = await rewrite(manifest);
        expect(out.split('\n')).toEqual(['#EXTM3U', '#', resolveLocation('seg.ts')]);
    });

    it('keeps the tags a player needs, with their numbers', async () => {
        const manifest = [
            '#EXTM3U',
            '#EXT-X-VERSION:7',
            '#EXT-X-TARGETDURATION:6',
            '#EXT-X-MEDIA-SEQUENCE:0',
            '#EXT-X-PROGRAM-DATE-TIME:2020-01-01T00:00:00.000+09:00',
            '#EXT-X-KEY:METHOD=AES-128,URI="seg.key",IV=0x00000000000000000000000000000001',
            '#EXT-X-MAP:URI="init.mp4",BYTERANGE="720@0"',
            '#EXTINF:6.006,Some title',
            'seg-1.m4s',
            '#EXT-X-ENDLIST',
        ].join('\n');
        const out = (await rewrite(manifest)).split('\n');
        expect(out[1]).toBe('#EXT-X-VERSION:7');
        expect(out[4]).toBe('#EXT-X-PROGRAM-DATE-TIME:2020-01-01T00:00:00.000+09:00');
        expect(out[5]).toBe(`#EXT-X-KEY:METHOD=AES-128,URI="${resolveLocation('seg.key')}",IV=0x00000000000000000000000000000001`);
        expect(out[6]).toBe(`#EXT-X-MAP:URI="${resolveLocation('init.mp4')}",BYTERANGE="720@0"`);
        expect(out[7]).toBe('#EXTINF:6.006,');
        expect(out[8]).toBe(resolveLocation('seg-1.m4s'));
        expect(out[9]).toBe('#EXT-X-ENDLIST');
    });
});

describe('the loader of the HLS player', () => {
    const ORIGIN = 'https://rag.example';

    it('takes this origin, data: and a blob: of this origin', () => {
        for (const url of [
            '/api/fs/files/a/relative?path=x.ts',
            `${ORIGIN}/api/fs/files/a`,
            'data:,',
            'data:video/mp2t;base64,AAAA',
            `blob:${ORIGIN}/0b3c7d1e-0000-4000-8000-000000000000`,
        ]) {
            expect(isLocalHlsUrl(url, ORIGIN), url).toBe(true);
        }
    });

    it('refuses every other spelling', () => {
        for (const url of [
            'https://t.example/k',
            'http://rag.example/k',
            '//t.example/k',
            '\\\\t.example\\k',
            'ws://t.example/k',
            'blob:https://t.example/0b3c7d1e',
            'https://rag.example.t.example/k',
            'https://rag.example@t.example/k',
        ]) {
            expect(isLocalHlsUrl(url, ORIGIN), url).toBe(false);
        }
    });

    it('fails a request to another origin without passing it on', () => {
        const loaded: string[] = [];
        class Base {
            context: unknown = null;
            stats = {} as never;
            destroy() {}
            abort() {}
            load(context: { url: string }) {
                loaded.push(context.url);
            }
        }
        const Guarded = withLocalOnlyLoader(Base as never, ORIGIN);
        const errors: Array<{ code: number; text: string }> = [];
        const callbacks = { onError: (error: { code: number; text: string }) => errors.push(error) } as never;
        const loader = new (Guarded as unknown as new () => { load: (c: unknown, cfg: unknown, cb: unknown) => void })();
        loader.load({ url: 'https://t.example/k' }, {}, callbacks);
        loader.load({ url: `${ORIGIN}/api/fs/files/a` }, {}, callbacks);
        loader.load({ url: 'data:,' }, {}, callbacks);
        expect(loaded).toEqual([`${ORIGIN}/api/fs/files/a`, 'data:,']);
        expect(errors).toHaveLength(1);
        expect(errors[0].text).toContain('blocked');
    });
});
