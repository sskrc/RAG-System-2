import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { digestsOf, loadAbout, MAX_NOTICES_BYTES } from '../aboutLoader';
import { forgetBundleList } from '../bundleList';
import { FETCH_WITHIN_MS } from '../fetchWithin';

// The notices the section shows are the bundle's: asked for by the digest the bundle's list gives, and shown only if what came is that file.

const ORIGIN = 'https://rag.example';
const NOTICES = fileURLToPath(new URL('../../../../../../../../fm-audio/notices.json', import.meta.url));
const present = fs.existsSync(NOTICES);
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const bytesOf = () => new Uint8Array(fs.readFileSync(NOTICES));

const listFor = (bytes: Uint8Array) => ({ files: { 'notices.json': { sha256: digest(bytes), size: bytes.length }, 'THIRD_PARTY_NOTICES.txt': { sha256: 'a'.repeat(64) }, 'licenses/BSD-2-Clause-98fmplayer.txt': { sha256: 'b'.repeat(64) } } });

function server(list: unknown, body: Uint8Array | null | 'hang') {
    const asked: { url: string; init?: RequestInit }[] = [];
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
        asked.push({ url, init });
        if (url.endsWith('/bundle.json')) return list === null ? null : new Response(JSON.stringify(list));
        if (body === 'hang') return new Promise<Response | null>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
        return body === null ? null : new Response(body as unknown as BodyInit);
    });
    return { fetcher, asked };
}

beforeEach(() => forgetBundleList());
afterEach(() => {
    vi.useRealTimers();
    forgetBundleList();
});

describe('digestsOf', () => {
    it('takes the digest of each file the list gives one for, and none that is not a digest', () => {
        expect(digestsOf({ files: { a: { sha256: 'a'.repeat(64) }, b: { sha256: 'zz' }, c: null, d: 5, e: {} } })).toEqual({ a: 'a'.repeat(64) });
        for (const list of [null, undefined, 5, 'x', [], {}, { files: null }, { files: [] }, { files: 'x' }]) expect(digestsOf(list), JSON.stringify(list)).toBeNull();
    });
});

describe('loadAbout', () => {
    it.skipIf(!present)('asks for the list and then for notices.json with the digest, and gives what the file says of the engine', async () => {
        const bytes = bytesOf();
        const { fetcher, asked } = server(listFor(bytes), bytes);
        const result = await loadAbout('pmd', 'ja', ORIGIN, fetcher);
        expect(result.kind).toBe('ready');
        if (result.kind === 'ready') {
            expect(result.model.title).toContain('PMD');
            expect(result.model.noticesUrl).toBe(`/libs/fm-audio/THIRD_PARTY_NOTICES.txt?v=${'a'.repeat(16)}`);
            expect(result.model.upstreams[0].licenseTextUrl).toBe(`/libs/fm-audio/licenses/BSD-2-Clause-98fmplayer.txt?v=${'b'.repeat(16)}`);
        }
        expect(asked.map((a) => a.url)).toEqual([`${ORIGIN}/libs/fm-audio/bundle.json`, `${ORIGIN}/libs/fm-audio/notices.json?v=${digest(bytes).slice(0, 16)}`]);
        // never a copy the browser kept for itself
        for (const a of asked) expect(a.init?.cache).toBe('no-cache');
    });

    it('gives nothing when what came is not the file the list names, though it is a notices file that has the engine', async () => {
        const named = new TextEncoder().encode('{"engines":[{"id":"pmd","title":"the bundle"}]}');
        const swapped = new TextEncoder().encode('{"engines":[{"id":"pmd","title":"another"}]}');
        expect((await loadAbout('pmd', 'ja', ORIGIN, server(listFor(named), swapped).fetcher)).kind).toBe('failed');
        forgetBundleList();
        expect((await loadAbout('pmd', 'ja', ORIGIN, server(listFor(named), named).fetcher)).kind).toBe('ready');
    });

    it('gives nothing when there is no list, or the list does not name the file, or names it badly', async () => {
        const bytes = new TextEncoder().encode('{"engines":[{"id":"pmd"}]}');
        expect((await loadAbout('pmd', 'ja', ORIGIN, server(null, bytes).fetcher)).kind).toBe('failed');
        forgetBundleList();
        expect((await loadAbout('pmd', 'ja', ORIGIN, server({ files: {} }, bytes).fetcher)).kind).toBe('failed');
        forgetBundleList();
        expect((await loadAbout('pmd', 'ja', ORIGIN, server({ files: { 'notices.json': { sha256: 'short' } } }, bytes).fetcher)).kind).toBe('failed');
        forgetBundleList();
        expect((await loadAbout('pmd', 'ja', ORIGIN, server({ files: { 'notices.json': { sha256: digest(bytes) } } }, null).fetcher)).kind).toBe('failed');
    });

    it('gives the engine when the file is a notices file with it, and nothing when it has none, or is not JSON, or is not text', async () => {
        const good = new TextEncoder().encode('{"engines":[{"id":"pmd","title":"T"}]}');
        const result = await loadAbout('pmd', 'ja', ORIGIN, server(listFor(good), good).fetcher);
        expect(result.kind === 'ready' && result.model.title).toBe('T');
        for (const body of [new TextEncoder().encode('{"engines":[{"id":"other"}]}'), new TextEncoder().encode('not json'), Uint8Array.of(0xff, 0xfe, 0x00, 0x80), new Uint8Array(0)]) {
            forgetBundleList();
            expect((await loadAbout('pmd', 'ja', ORIGIN, server(listFor(body), body).fetcher)).kind).toBe('failed');
        }
    });

    it('does not read a file larger than a notices file can be, though it is one (JSON, then blanks)', async () => {
        const json = '{"engines":[{"id":"pmd","title":"T"}]}';
        const big = new TextEncoder().encode(json + ' '.repeat(MAX_NOTICES_BYTES));
        expect((await loadAbout('pmd', 'ja', ORIGIN, server(listFor(big), big).fetcher)).kind).toBe('failed');
        forgetBundleList();
        const fits = new TextEncoder().encode(json + ' '.repeat(1000));
        expect((await loadAbout('pmd', 'ja', ORIGIN, server(listFor(fits), fits).fetcher)).kind).toBe('ready');
    });

    it('does not show a file that is not UTF-8 (a byte that is no character inside a string)', async () => {
        const bad = Uint8Array.from([...new TextEncoder().encode('{"engines":[{"id":"pmd","title":"a'), 0xff, ...new TextEncoder().encode('b"}]}')]);
        expect((await loadAbout('pmd', 'ja', ORIGIN, server(listFor(bad), bad).fetcher)).kind).toBe('failed');
    });

    it('stops waiting for a server that does not answer, after the time the viewer waits for anything', async () => {
        vi.useFakeTimers();
        const bytes = new TextEncoder().encode('{"engines":[{"id":"pmd"}]}');
        const { fetcher } = server(listFor(bytes), 'hang');
        const result = loadAbout('pmd', 'ja', ORIGIN, fetcher);
        await vi.advanceTimersByTimeAsync(FETCH_WITHIN_MS + 1);
        expect((await result).kind).toBe('failed');
        expect(vi.getTimerCount()).toBe(0);
    });
});
