// @vitest-environment jsdom
import { StrictMode, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ShortcutProvider } from '@sskrc/ui-kit/shortcuts';
import { ApiError } from '../../../../../../lib/api/errors';
import { FmMusicSource } from '../FmMusicSource';
import type { FmEngineRow } from '../fmEngines';
import { FM_ENGINES } from '../fmEngines';
import { looksLikePmd } from '../pmdSniff';
import { createPmdView } from '../pmdView';
import { RHYTHM_ROM_SIZE } from '../rhythmRom';
import { fakePage, type FakePage } from './fakeEnvironment';
import { pmdSong, textCorpus } from './pmdSniffCorpus';
import type { FmCompanion, FmFile, FmSongInfo } from '../engine-protocol';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-i18next', () => {
    const t = (key: string, values?: Record<string, unknown>) => (values ? `${key}|${JSON.stringify(values)}` : key);
    return { useTranslation: () => ({ t, i18n: { language: 'ja' } }) };
});

// The source of a song for the viewer: it reads the song, finds the engine, asks the server for the files the song names and for a ROM of the
// person's, and gives the viewer one song, one list of files and one ROM (the same objects each time: a new one would load the song again).

beforeEach(() => {
    const context = { fillRect() {}, clearRect() {}, setTransform() {}, fillStyle: '' };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => context) as unknown as HTMLCanvasElement['getContext']);
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    vi.stubGlobal('ResizeObserver', class {
        constructor(private readonly callback: ResizeObserverCallback) {}
        observe() {
            this.callback([{ contentRect: { width: 900, height: 600 } } as ResizeObserverEntry], this as unknown as ResizeObserver);
        }
        disconnect() {}
        unobserve() {}
    });
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

let host: HTMLDivElement;
let root: Root;
let page: FakePage;
beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
});

const ascii = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const SHIPPED = Uint8Array.from({ length: RHYTHM_ROM_SIZE }, (_, i) => (i * 7 + 1) & 0xff);
const USER_ROM = Uint8Array.from({ length: RHYTHM_ROM_SIZE }, (_, i) => (i * 11 + 5) & 0xff);
const SONG = pmdSong({ partBytes: [3] });

const needed = (slot: number, name: string): FmCompanion => ({ slot, nameBytes: ascii(name), status: 'needed' });
const infoWith = (companions: FmCompanion[]): FmSongInfo => ({ text: [ascii('T')], tones: [], companions });

const ApiNotFound = () => new ApiError({ kind: 'client', status: 404, message: 'not found' });

/** The server: the song at its content route, and the files next to it at the relative route; a name it does not have is a 404. */
function server(options: { song?: Uint8Array | (() => Response); next?: Record<string, Uint8Array | (() => Response)>; fail?: number; declaredSong?: number }) {
    const asked: { path: string | null; url: string }[] = [];
    const fetcher = vi.fn(async (url: string) => {
        const parsed = new URL(url, 'http://x');
        const relative = parsed.pathname.endsWith('/relative');
        const path = relative ? parsed.searchParams.get('path') : null;
        asked.push({ path, url });
        if (options.fail) throw new ApiError({ kind: options.fail >= 500 ? 'server' : 'client', status: options.fail, message: 'x' });
        const body = relative ? options.next?.[path ?? ''] : options.song;
        if (!body) throw ApiNotFound();
        return typeof body === 'function' ? body() : new Response(body as unknown as BodyInit, { headers: { 'Content-Length': String(options.declaredSong ?? body.length) } });
    });
    return { fetcher, asked, relative: () => asked.filter((a) => a.path !== null).map((a) => a.path as string) };
}

interface MountOptions {
    server: ReturnType<typeof server>;
    info?: FmSongInfo;
    infoFor?: (files: FmFile[]) => FmSongInfo;
    filename?: string;
    fileSizeBytes?: number;
    shareToken?: string;
    strict?: boolean;
    uuid?: string;
    shipped?: Uint8Array | null;
}

function mount(options: MountOptions) {
    page = fakePage({ info: options.info ?? infoWith([]), infoFor: options.infoFor });
    const engine = createPmdView(() => page.env, async () => options.shipped === undefined ? SHIPPED : options.shipped);
    const loads = { count: 0 };
    const row: FmEngineRow = { ...FM_ENGINES[0], sniff: looksLikePmd, load: async () => { loads.count++; return engine; } };
    // the table is the page's: one array, as FM_ENGINES is
    const rows = [row];
    const tree = (uuid: string, extra: Record<string, unknown> = {}) => {
        const element = (
            <ShortcutProvider>
                <FmMusicSource
                    fileUuid={uuid}
                    filename={options.filename ?? 'LOFI3.M2'}
                    shareToken={options.shareToken}
                    fileSizeBytes={options.fileSizeBytes ?? 0}
                    engines={rows}
                    fetcher={options.server.fetcher}
                    {...extra}
                />
            </ShortcutProvider>
        );
        return options.strict ? <StrictMode>{element}</StrictMode> : element;
    };
    act(() => root.render(tree(options.uuid ?? 'uuid-1')));
    return { rerender: (uuid = options.uuid ?? 'uuid-1', extra: Record<string, unknown> = {}) => act(() => root.render(tree(uuid, extra))), loads };
}

const settle = async () => {
    await act(async () => {
        for (let i = 0; i < 40; i++) await Promise.resolve();
    });
};

describe('the source of a song', () => {
    it('reads the song by its content route and loads it once, with the shipped samples when there is no ROM of the person\'s', async () => {
        const s = server({ song: SONG });
        const { loads } = mount({ server: s });
        await settle();
        const loadsSent = page.worker().sent('load');
        expect(loadsSent).toHaveLength(1);
        expect(Array.from(loadsSent[0].song)).toEqual(Array.from(SONG));
        expect(loadsSent[0].files).toEqual([]);
        expect(Array.from(loadsSent[0].rhythmRom ?? [])).toEqual(Array.from(SHIPPED));
        expect(loads.count).toBe(1);
        expect(s.asked[0].path).toBeNull();
        expect(s.asked[0].url).toContain('uuid-1');
        // the ROM is asked for once, by its name, next to the song
        expect(s.relative()).toEqual(['ym2608_adpcm_rom.bin']);
    });

    it('gives the engine a ROM of the person\'s when it is 8192 bytes, and says so', async () => {
        const s = server({ song: SONG, next: { 'ym2608_adpcm_rom.bin': USER_ROM } });
        mount({ server: s });
        await settle();
        expect(Array.from(page.worker().sent('load')[0].rhythmRom ?? [])).toEqual(Array.from(USER_ROM));
    });

    it('does not give the engine a ROM that is not 8192 bytes, of any size, and says it was not used; the engine gets the shipped samples', async () => {
        for (const size of [0, 100, 8191, 8193, 100000]) {
            const s = server({ song: SONG, next: { 'ym2608_adpcm_rom.bin': new Uint8Array(size).fill(3) } });
            act(() => root.unmount());
            root = createRoot(host);
            mount({ server: s });
            await settle();
            const sent = page.worker().sent('load')[0];
            expect(Array.from(sent.rhythmRom ?? []), `size ${size}`).toEqual(Array.from(SHIPPED));
            expect(host.textContent, `size ${size}`).toContain('preview.fmMusic.rhythm.refusedSize');
        }
    });

    it('does not read a ROM that is a huge file: no more than a ROM and one byte', async () => {
        let pulled = 0;
        const huge = () => new Response(new ReadableStream<Uint8Array>({
            pull(controller) {
                pulled++;
                controller.enqueue(new Uint8Array(4096).fill(1));
            },
        }), { headers: { 'Content-Length': String(2 ** 40) } });
        const s = server({ song: SONG, next: { 'ym2608_adpcm_rom.bin': huge } });
        mount({ server: s });
        await settle();
        expect(pulled).toBeLessThanOrEqual(5);
        expect(Array.from(page.worker().sent('load')[0].rhythmRom ?? [])).toEqual(Array.from(SHIPPED));
    });

    it('looks for a file the song names, once, and loads the song again with it: two loads in all, however often it is drawn', async () => {
        const bank = Uint8Array.of(9, 9, 9);
        const s = server({ song: SONG, next: { 'TEST.PPC': bank } });
        const named = (files: FmFile[]) => infoWith([{ ...needed(0, 'TEST'), status: files.some((f) => f.slot === 0) ? 'loaded' : 'needed' }]);
        const { rerender } = mount({ server: s, infoFor: named });
        await settle();
        const sent = page.worker().sent('load');
        expect(sent).toHaveLength(2);
        expect(sent[0].files).toEqual([]);
        expect(sent[1].files).toEqual([{ slot: 0, bytes: bank }]);
        expect(s.relative()).toEqual(['ym2608_adpcm_rom.bin', 'TEST.PPC']);
        rerender();
        rerender('uuid-1', { fileSizeBytes: 0 });
        await settle();
        expect(page.worker().sent('load')).toHaveLength(2);
        expect(s.relative()).toHaveLength(2);
        // it was found: the screen has nothing to say of it
        expect(host.textContent).not.toContain('preview.fmMusic.companion');
    });

    it('looks for a name that was not found once, though the song is loaded again for the file that was (the second load names it still)', async () => {
        const bank = Uint8Array.of(7, 7);
        const s = server({ song: SONG, next: { 'TESTPPC.PPC': bank } });
        const both = (files: FmFile[]) => infoWith([{ ...needed(0, 'TESTPPC'), status: files.some((f) => f.slot === 0) ? 'loaded' : 'needed' }, needed(1, 'GHOST')]);
        mount({ server: s, infoFor: both });
        await settle();
        expect(page.worker().sent('load')).toHaveLength(2);
        expect(page.worker().sent('load')[1].files.map((f) => f.slot)).toEqual([0]);
        const ghost = s.relative().filter((path) => path.toUpperCase().startsWith('GHOST'));
        expect(new Set(ghost).size).toBe(ghost.length);
        expect(s.relative().filter((path) => path === 'TESTPPC.PPC')).toHaveLength(1);
        expect(host.textContent).toContain('preview.fmMusic.companion.needed|{"name":"GHOST"}');
    });

    it('says it is looking for the files while it is, and says nothing of one not found until it has looked', async () => {
        let release: () => void = () => undefined;
        const gate = new Promise<void>((resolve) => { release = resolve; });
        const slow = server({ song: SONG });
        const inner = slow.fetcher;
        const fetcher = vi.fn(async (url: string) => {
            if (new URL(url, 'http://x').searchParams.get('path') === 'GHOST.PPC') await gate;
            return inner(url);
        });
        mount({ server: { ...slow, fetcher } as ReturnType<typeof server>, info: infoWith([needed(0, 'GHOST')]) });
        await settle();
        expect(host.textContent).toContain('preview.fmMusic.companion.loading');
        expect(host.textContent).not.toContain('preview.fmMusic.companion.needed');
        release();
        await settle();
        expect(host.textContent).not.toContain('preview.fmMusic.companion.loading');
        expect(host.textContent).toContain('preview.fmMusic.companion.needed|{"name":"GHOST"}');
    });

    it('says a file it did not find is not found, and loads the song once, asking each name once', async () => {
        const s = server({ song: SONG });
        mount({ server: s, info: infoWith([needed(0, 'GONE')]) });
        await settle();
        expect(page.worker().sent('load')).toHaveLength(1);
        const names = s.relative().filter((path) => path !== 'ym2608_adpcm_rom.bin');
        expect(new Set(names).size).toBe(names.length);
        expect(names[0]).toBe('GONE.PPC');
        expect(host.textContent).toContain('preview.fmMusic.companion.needed|{"name":"GONE"}');
        expect(host.textContent).not.toContain('companion.loading');
    });

    it('does not ask for a name that cannot be a file name, and says so', async () => {
        const s = server({ song: SONG });
        mount({ server: s, info: infoWith([needed(0, '../../etc/passwd'.slice(0, 12)), needed(1, 'A\\B')]) });
        await settle();
        expect(s.relative()).toEqual(['ym2608_adpcm_rom.bin']);
        expect(host.textContent).toContain('preview.fmMusic.companion.problem.invalid|{"name":"../../etc/pa"}');
        expect(host.textContent).toContain('preview.fmMusic.companion.problem.invalid|{"name":"A\\\\B"}');
        expect(host.textContent).not.toContain('companion.needed');
    });

    it('says a file larger than the engine takes was not loaded, and does not read it', async () => {
        let pulled = 0;
        const big = () => new Response(new ReadableStream<Uint8Array>({ pull(controller) { pulled++; controller.enqueue(new Uint8Array(1024)); } }), { headers: { 'Content-Length': String(500 * 1024 * 1024) } });
        const s = server({ song: SONG, next: { 'BIG.PPC': big } });
        mount({ server: s, info: infoWith([needed(0, 'BIG')]) });
        await settle();
        expect(pulled).toBeLessThanOrEqual(2);
        expect(page.worker().sent('load')).toHaveLength(1);
        expect(host.textContent).toContain('preview.fmMusic.companion.problem.tooLarge|{"name":"BIG"}');
    });

    it('says a file it could not read could not be read, and tries no other name', async () => {
        const failing = () => { throw new ApiError({ kind: 'server', status: 500, message: 'x' }); };
        const s = server({ song: SONG, next: { 'BAD.PPC': failing } });
        mount({ server: s, info: infoWith([needed(0, 'BAD')]) });
        await settle();
        expect(s.relative().filter((path) => path.startsWith('BAD'))).toEqual(['BAD.PPC']);
        expect(host.textContent).toContain('preview.fmMusic.companion.problem.unreadable|{"name":"BAD"}');
    });

    it('through a share link that is one file, says its neighbours cannot be read, and does not ask again', async () => {
        const share = () => { throw new ApiError({ kind: 'client', status: 400, message: 'Share is a single file' }); };
        const s = server({ song: SONG, next: { 'ym2608_adpcm_rom.bin': share, 'A.PPC': share, 'B.PZI': share } });
        mount({ server: s, shareToken: 'tok-123', info: infoWith([needed(0, 'A'), needed(1, 'B')]) });
        await settle();
        expect(s.asked.every((a) => a.url.includes('tok-123'))).toBe(true);
        expect(s.relative().filter((path) => path !== 'ym2608_adpcm_rom.bin')).toEqual(['A.PPC']);
        expect(host.textContent).toContain('preview.fmMusic.companion.problem.shared|{"name":"A"}');
        expect(host.textContent).toContain('preview.fmMusic.companion.problem.shared|{"name":"B"}');
        expect(page.worker().sent('load')).toHaveLength(1);
    });

    it('stops at once for a file its size says is larger than any song, without asking for it', async () => {
        const s = server({ song: SONG });
        mount({ server: s, fileSizeBytes: 70000 });
        await settle();
        expect(s.asked).toEqual([]);
        expect(host.textContent).toContain('preview.fmMusic.error.size');
        expect(page.workers).toHaveLength(0);
    });

    it('stops reading a song that is larger than its size said, and says it is out of range', async () => {
        let pulled = 0;
        const endless = () => new Response(new ReadableStream<Uint8Array>({ pull(controller) { pulled++; controller.enqueue(new Uint8Array(16384)); } }));
        mount({ server: server({ song: endless }), fileSizeBytes: 100 });
        await settle();
        expect(pulled).toBeLessThanOrEqual(8);
        expect(host.textContent).toContain('preview.fmMusic.error.size');
    });

    it('says an empty file of a PMD extension is out of range, and starts no engine for it', async () => {
        mount({ server: server({ song: new Uint8Array(0) }), filename: 'EMPTY.MZ' });
        await settle();
        expect(host.textContent).toContain('preview.fmMusic.error.size');
        expect(page.workers).toHaveLength(0);
    });

    it('says a file that is not a song of any engine, given as `.m` text, is not a song', async () => {
        const text = textCorpus().find((entry) => entry.name === 'matlab-0-utf8')!.bytes;
        const s = server({ song: text });
        mount({ server: s, filename: 'plot.m' });
        await settle();
        expect(host.textContent).toContain('preview.fmMusic.error.format');
        expect(page.workers).toHaveLength(0);
    });

    it('takes a song with an extension of its own without looking inside it (the engine says it is not one)', async () => {
        mount({ server: server({ song: textCorpus()[0].bytes }), filename: 'SONG.MZ' });
        await settle();
        expect(page.worker().sent('load')).toHaveLength(1);
    });

    it('says the song could not be read when the server fails, or has no such file', async () => {
        for (const status of [404, 500]) {
            act(() => root.unmount());
            root = createRoot(host);
            mount({ server: server({ fail: status }) });
            await settle();
            expect(host.textContent, String(status)).toContain('preview.fmMusic.source.failed');
        }
    });

    it('is a new song for another file: nothing of the last one\'s files or notices is carried over', async () => {
        const s = server({ song: SONG, next: { 'TEST.PPC': Uint8Array.of(1) } });
        const named = (files: FmFile[]) => infoWith([{ ...needed(0, 'TEST'), status: files.length ? 'loaded' : 'needed' }]);
        const { rerender } = mount({ server: s, infoFor: named, uuid: 'uuid-1' });
        await settle();
        expect(page.worker().sent('load')).toHaveLength(2);
        rerender('uuid-2');
        await settle();
        // the second song starts with no files, and looks for its own
        const second = page.worker().sent('load');
        expect(second[0].files).toEqual([]);
        expect(second).toHaveLength(2);
        expect(s.relative().filter((path) => path === 'TEST.PPC')).toHaveLength(2);
    });

    it('under StrictMode opens the song once and looks for its files once', async () => {
        const s = server({ song: SONG, next: { 'TEST.PPC': Uint8Array.of(1) } });
        const named = (files: FmFile[]) => infoWith([{ ...needed(0, 'TEST'), status: files.length ? 'loaded' : 'needed' }]);
        mount({ server: s, infoFor: named, strict: true });
        await settle();
        expect(page.worker().sent('load').length).toBeLessThanOrEqual(2);
        expect(page.workers.filter((w) => !w.terminated)).toHaveLength(1);
        expect(s.relative().filter((path) => path === 'TEST.PPC')).toHaveLength(1);
    });
});
