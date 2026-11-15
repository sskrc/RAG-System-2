// @vitest-environment jsdom
import { StrictMode, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ShortcutProvider } from '../../../../../../shortcuts';
import { ApiError } from '../../../../../../lib/api/errors';
import { FmMusicSource } from '../FmMusicSource';
import type { FmEngineRow } from '../fmEngines';
import { FM_ENGINES } from '../fmEngines';
import { looksLikeMuc, MUC_SONG_MAX } from '../mucText';
import { looksLikePmd } from '../pmdSniff';
import { PREVIEW_SNIFF_BYTES } from '../../../../utils/previewText';
import { createPmdView } from '../pmdView';
import { RHYTHM_ROM_SIZE } from '../rhythmRom';
import { fakePage, type FakePage } from './fakeEnvironment';
import { pmdSong, textCorpus } from './pmdSniffCorpus';
import { FETCH_WITHIN_MS } from '../fetchWithin';
import type { FmCompanion, FmFile, FmSongInfo } from '../engine-protocol';
import type { FmEngineView } from '../fmView';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// what the "about" section asks for is what this test reads: the section is not given a network
const aboutAsked = vi.hoisted(() => vi.fn(async (...args: [engineId: string, language: string]) => ({ kind: 'failed' as const, asked: args })));
vi.mock('../aboutLoader', () => ({ loadAbout: aboutAsked }));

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
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    aboutAsked.mockClear();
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
const infoWith = (companions: FmCompanion[]): FmSongInfo => ({ text: [ascii('T')], tones: [], companions, core: { chip: 'ymfm', ssg: 'libopna' } });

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
    /** The row's name in the notices (it may not be the view's id). */
    noticesId?: string;
    /** The row has this extension of its own (and no shared one): a file of it is taken without looking inside. */
    ownExtension?: string;
    /** The engine's view, when `load()` is to give something else (or fail). */
    loadEngine?: () => Promise<FmEngineView>;
    /** What the row says differently (its extensions, its sniff, how large a song it takes). */
    row?: Partial<FmEngineRow>;
}

function mount(options: MountOptions) {
    page = fakePage({ info: options.info ?? infoWith([]), infoFor: options.infoFor });
    const engine = createPmdView(() => page.env, async () => options.shipped === undefined ? SHIPPED : options.shipped);
    const loads = { count: 0 };
    const row: FmEngineRow = { ...FM_ENGINES[0], noticesId: options.noticesId ?? 'pmd', ...(options.ownExtension ? { extensions: [options.ownExtension], sharedExtensions: [] } : {}), sniff: looksLikePmd, load: options.loadEngine ?? (async () => { loads.count++; return engine; }), ...options.row };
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
    it('judges the file by the head the registry judged by: a control character after the first 64 KiB of a `.muc` is not a reason for an error where the registry saw a song', async () => {
        const mml = 'A t200 @1 o4 c\n#title x\n';
        const filler = '; filler\n'.repeat(9000);
        const head = ascii(mml + filler);
        expect(head.length).toBeGreaterThan(PREVIEW_SNIFF_BYTES);
        // the whole file is not text any more (a NUL at the end): judged whole it is refused, judged by its head it is a song
        const song = Uint8Array.from([...head, 0]);
        expect(looksLikeMuc(song)).toBe(false);
        expect(looksLikeMuc(song.subarray(0, PREVIEW_SNIFF_BYTES))).toBe(true);
        const row = { extensions: [], sharedExtensions: ['muc'], sniff: looksLikeMuc, maxSongBytes: MUC_SONG_MAX };
        mount({ server: server({ song }), filename: 'SONG.MUC', row });
        await settle();
        expect(host.textContent).not.toContain('preview.fmMusic.error');
        expect(page.worker().sent('load')).toHaveLength(1);
    });

    it('says the file is too large when it is past what a `.muc` song is, as it does for the other engines', async () => {
        const row = { extensions: [], sharedExtensions: ['muc'], sniff: looksLikeMuc, maxSongBytes: MUC_SONG_MAX };
        const s = server({ song: ascii('#title x\nA t200 @1 o4 c\n') });
        mount({ server: s, filename: 'SONG.MUC', row, fileSizeBytes: MUC_SONG_MAX + 1 });
        await settle();
        expect(host.textContent).toContain('preview.fmMusic.error.size');
        // and it was not asked for
        expect(s.asked).toHaveLength(0);
    });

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

    it('says an empty file, of the extensions a PMD song has, is not a song (the head decides, as it does for .m)', async () => {
        for (const name of ['EMPTY.MZ', 'EMPTY.M2']) {
            act(() => root.unmount());
            root = createRoot(host);
            mount({ server: server({ song: new Uint8Array(0) }), filename: name });
            await settle();
            expect(host.textContent, name).toContain('preview.fmMusic.error.format');
            expect(page.workers).toHaveLength(0);
        }
    });

    it('says a file that is not a song of any engine, given as `.m` text, is not a song', async () => {
        const text = textCorpus().find((entry) => entry.name === 'matlab-0-utf8')!.bytes;
        const s = server({ song: text });
        mount({ server: s, filename: 'plot.m' });
        await settle();
        expect(host.textContent).toContain('preview.fmMusic.error.format');
        expect(page.workers).toHaveLength(0);
    });

    it('does not take Macaulay2 source called .m2, nor text called .mz: they are not songs', async () => {
        const macaulay = new TextEncoder().encode('R = QQ[x,y,z]\nI = ideal(x^2 - y*z)\n');
        for (const [name, bytes] of [['ring.m2', macaulay], ['SONG.MZ', textCorpus()[0].bytes]] as const) {
            act(() => root.unmount());
            root = createRoot(host);
            mount({ server: server({ song: bytes as Uint8Array }), filename: name });
            await settle();
            expect(host.textContent, name).toContain('preview.fmMusic.error.format');
            expect(page.workers, name).toHaveLength(0);
        }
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

    it('opens without the person\'s ROM when the ROM\'s request does not answer: after the time the viewer waits for anything (10 s), not 30', async () => {
        vi.useFakeTimers();
        const base = server({ song: SONG });
        const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
            if (new URL(url, 'http://x').searchParams.get('path') === 'ym2608_adpcm_rom.bin') {
                return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
            }
            return base.fetcher(url);
        });
        mount({ server: { ...base, fetcher } });
        await vi.advanceTimersByTimeAsync(FETCH_WITHIN_MS - 1000);
        await settle();
        expect(page.workers).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(1500);
        await settle();
        expect(page.worker().sent('load')).toHaveLength(1);
        // the engine had no ROM of the person's: the shipped image
        expect(Array.from(page.worker().sent('load')[0].rhythmRom ?? [])).toEqual(Array.from(SHIPPED));
    });

    it('stops the search of a song that is left: its request is ended, no other name is asked for, and the next song\'s search is its own', async () => {
        const base = server({ song: SONG });
        const asked: { uuid: string; path: string; signal: AbortSignal | null | undefined }[] = [];
        const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
            const parsed = new URL(url, 'http://x');
            const path = parsed.searchParams.get('path');
            if (path?.toUpperCase().startsWith('GHOST')) {
                asked.push({ uuid: parsed.pathname.split('/files/')[1].split('/')[0], path, signal: init?.signal });
                return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
            }
            return base.fetcher(url);
        });
        const { rerender } = mount({ server: { ...base, fetcher }, info: infoWith([needed(0, 'GHOST')]), uuid: 'uuid-1' });
        await settle();
        expect(asked.map((a) => `${a.uuid}:${a.path}`)).toEqual(['uuid-1:GHOST.PPC']);
        expect(asked[0].signal?.aborted).toBe(false);
        rerender('uuid-2');
        await settle();
        expect(asked[0].signal?.aborted).toBe(true);
        expect(asked.filter((a) => a.uuid === 'uuid-1')).toHaveLength(1);
        expect(asked.filter((a) => a.uuid === 'uuid-2').map((a) => a.path)).toEqual(['GHOST.PPC']);
        // and when the viewer goes, so does the search
        act(() => root.unmount());
        root = createRoot(host);
        expect(asked[1].signal?.aborted).toBe(true);
        expect(host.textContent).not.toContain('companion.problem');
    });

    it('gives the "about" section the row\'s name in the notices, not the view\'s id', async () => {
        mount({ server: server({ song: SONG }), noticesId: 'pmd-in-the-notices' });
        await settle();
        const details = host.querySelector('details') as HTMLDetailsElement;
        expect(details).not.toBeNull();
        await act(async () => {
            details.open = true;
            details.dispatchEvent(new Event('toggle'));
        });
        await settle();
        expect(aboutAsked).toHaveBeenCalledTimes(1);
        expect(aboutAsked.mock.calls[0][0]).toBe('pmd-in-the-notices');
    });

    it('says the playing part could not be loaded (not that the song could not be read) when the engine\'s module does not come', async () => {
        mount({ server: server({ song: SONG }), loadEngine: () => Promise.reject(new Error('Failed to fetch dynamically imported module')) });
        await settle();
        expect(host.textContent).toContain('preview.fmMusic.source.engine');
        expect(host.textContent).not.toContain('preview.fmMusic.source.failed');
        expect(page.workers).toHaveLength(0);
    });

    it('does not let a late read under an earlier effect overwrite a later one (the file\'s size changed and the song was read again)', async () => {
        const later = pmdSong({ partBytes: [5] });
        let release: () => void = () => undefined;
        const gate = new Promise<void>((resolve) => { release = resolve; });
        const base = server({ song: SONG });
        let contentReads = 0;
        const fetcher = vi.fn(async (url: string) => {
            if (new URL(url, 'http://x').pathname.endsWith('/relative')) return base.fetcher(url);
            contentReads++;
            if (contentReads === 1) {
                await gate;
                return new Response(SONG as unknown as BodyInit);
            }
            return new Response(later as unknown as BodyInit);
        });
        const { rerender } = mount({ server: { ...base, fetcher }, fileSizeBytes: 0 });
        await settle();
        rerender('uuid-1', { fileSizeBytes: 60 });
        await settle();
        release();
        await settle();
        const songs = page.worker().sent('load').map((message) => Array.from(message.song));
        expect(songs.length).toBeGreaterThan(0);
        for (const song of songs) expect(song).toEqual(Array.from(later));
    });

    it('says an empty file of a row\'s own extension is out of range (the engine would not take it), and starts nothing', async () => {
        mount({ server: server({ song: new Uint8Array(0) }), filename: 'EMPTY.ZZZ', ownExtension: 'zzz' });
        await settle();
        expect(host.textContent).toContain('preview.fmMusic.error.size');
        expect(page.workers).toHaveLength(0);
    });

    it('ends the ROM\'s request when the file is left before it answers', async () => {
        const base = server({ song: SONG });
        const signals: (AbortSignal | null | undefined)[] = [];
        const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
            if (new URL(url, 'http://x').searchParams.get('path') === 'ym2608_adpcm_rom.bin') {
                signals.push(init?.signal);
                return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
            }
            return base.fetcher(url);
        });
        const { rerender } = mount({ server: { ...base, fetcher }, uuid: 'uuid-1' });
        await settle();
        expect(signals).toHaveLength(1);
        expect(signals[0]?.aborted).toBe(false);
        rerender('uuid-2');
        await settle();
        expect(signals[0]?.aborted).toBe(true);
    });

    it('ends the reading of the song itself when the file is left before it has come', async () => {
        const base = server({ song: SONG });
        const signals: (AbortSignal | null | undefined)[] = [];
        const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
            if (!new URL(url, 'http://x').pathname.endsWith('/relative')) {
                signals.push(init?.signal);
                return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
            }
            return base.fetcher(url);
        });
        const { rerender } = mount({ server: { ...base, fetcher }, uuid: 'uuid-1' });
        await settle();
        expect(signals[0]?.aborted).toBe(false);
        rerender('uuid-2');
        await settle();
        expect(signals[0]?.aborted).toBe(true);
    });
});
