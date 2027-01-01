// @vitest-environment jsdom
import { Profiler, StrictMode, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ShortcutProvider } from '../../../../../../shortcuts';
import FmMusicViewer from '../FmMusicViewer';
import { createPmdView } from '../pmdView';
import { createGmeView } from '../gmeView';
import { RHYTHM_ROM_SIZE } from '../rhythmRom';
import { groupInk } from '../palette';
import { computeStageLayout } from '../fmDraw';
import { PMD_TRACK } from '../pmdState';
import { fakePage, BLOCK, type FakePage, type FakePageOptions } from './fakeEnvironment';
import { pmdStateWords, toneRecord, type StateWordsInit } from './pmdViewFixtures';
import type { FmEngineView } from '../fmView';
import type { FmEngineMeta, FmFile, FmSongInfo } from '../engine-protocol';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The words of the screen are its translation keys (and the values they are given), so a test names the state.
vi.mock('react-i18next', () => {
    const t = (key: string, values?: Record<string, unknown>) => (values ? `${key}|${JSON.stringify(values)}` : key);
    return { useTranslation: () => ({ t }) };
});

// ── what jsdom does not have: a canvas to draw on, a ResizeObserver, the frame clock, matchMedia

interface Rect {
    x: number;
    y: number;
    w: number;
    h: number;
    color: string;
}

class RecordingContext {
    rects: Rect[] = [];
    clears = 0;
    fillStyle = '';
    fillRect(x: number, y: number, w: number, h: number) {
        this.rects.push({ x, y, w, h, color: this.fillStyle });
    }
    clearRect() {
        this.clears++;
        this.rects = [];
    }
    setTransform() {}
}

let contexts: Map<HTMLCanvasElement, RecordingContext>;
let frameQueue: { id: number; callback: FrameRequestCallback }[];
let frameId: number;
let clockMs: number;
let observedWidth: number;
let reducedMotion: boolean;
/** The listeners of the device pixel ratio's media query: a test fires them as the browser does when the ratio changes. */
let mediaListeners: Set<() => void>;

const stageContext = () => [...contexts.entries()].find(([canvas]) => canvas.closest('[class*="stage"]'))?.[1];

/** Runs `count` animation frames, 16 ms apart on the frame clock. */
const runFrames = (count: number) => {
    for (let i = 0; i < count; i++) {
        clockMs += 16;
        const due = frameQueue;
        frameQueue = [];
        act(() => {
            for (const frame of due) frame.callback(clockMs);
        });
    }
};

beforeEach(() => {
    contexts = new Map();
    frameQueue = [];
    frameId = 0;
    clockMs = 100000;
    observedWidth = 900;
    reducedMotion = false;
    mediaListeners = new Set();
    const getContext = function (this: HTMLCanvasElement) {
        let context = contexts.get(this);
        if (!context) {
            context = new RecordingContext();
            contexts.set(this, context);
        }
        return context as unknown as CanvasRenderingContext2D;
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(getContext as unknown as HTMLCanvasElement['getContext']);
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
        frameQueue.push({ id: ++frameId, callback });
        return frameId;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
        frameQueue = frameQueue.filter((frame) => frame.id !== id);
    });
    vi.spyOn(performance, 'now').mockImplementation(() => clockMs);
    vi.stubGlobal('ResizeObserver', class {
        constructor(private readonly callback: ResizeObserverCallback) {}
        observe() {
            this.callback([{ contentRect: { width: observedWidth, height: 600 } } as ResizeObserverEntry], this as unknown as ResizeObserver);
        }
        disconnect() {}
        unobserve() {}
    });
    vi.stubGlobal('matchMedia', (query: string) => ({
        matches: reducedMotion && query.includes('reduced-motion'),
        media: query,
        addEventListener: (_type: string, listener: () => void) => { if (query.includes('resolution')) mediaListeners.add(listener); },
        removeEventListener: (_type: string, listener: () => void) => { mediaListeners.delete(listener); },
    }));
});

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

// ── the page

let host: HTMLDivElement;
let root: Root;
let page: FakePage;

const SONG = new Uint8Array([0, 1, 2, 3]);
const sjis = (text: string) => new TextEncoder().encode(text);

const SONG_INFO: FmSongInfo = {
    text: [sjis('Beach'), sjis('Ian'), null, sjis('first line'), sjis('second line')],
    tones: [
        toneRecord(3, 4, 5, [[31, 10, 4, 7, 2, 20, 1, 2, 3, 0], [30, 9, 3, 6, 1, 21, 0, 4, 2, 1], [29, 8, 2, 5, 0, 22, 2, 6, 1, 0], [28, 7, 1, 4, 3, 23, 3, 8, 0, 1]]),
        toneRecord(5, 0, 7, []),
    ],
    companions: [],
    core: { chip: 'ymfm', ssg: 'libopna' },
};

/** A rhythm image the engine would take: 8192 bytes that are not all one value. */
const romOf = (seed: number) => Uint8Array.from({ length: RHYTHM_ROM_SIZE }, (_, i) => (i * 7 + seed) & 0xff);
const SHIPPED = romOf(1);

interface MountOptions extends FakePageOptions {
    strict?: boolean;
    song?: Uint8Array;
    files?: FmFile[];
    onRender?: () => void;
    /** What the bundle ships: an image, null where it cannot be had, or a promise the test settles (the fetch still under way). */
    shipped?: Uint8Array | null | Promise<Uint8Array | null>;
    /** The ROM the person put next to the song. */
    rhythmRom?: Uint8Array | null;
    filename?: string;
    /** What the engine's view says differently from PMD's (the text of the song, say). */
    view?: Partial<FmEngineView>;
}

function mount(options: MountOptions = {}) {
    page = fakePage({ info: SONG_INFO, ...options });
    const shipped = options.shipped === undefined ? SHIPPED : options.shipped;
    const engine = { ...createPmdView(() => page.env, async () => shipped), ...options.view };
    const tree = (song: Uint8Array) => (
        <ShortcutProvider>
            <Profiler id="viewer" onRender={() => options.onRender?.()}>
                <FmMusicViewer engine={engine} song={song} filename={options.filename ?? "LOFI3.M2"} files={options.files} rhythmRom={options.rhythmRom} />
            </Profiler>
        </ShortcutProvider>
    );
    const wrap = (song: Uint8Array) => (options.strict ? <StrictMode>{tree(song)}</StrictMode> : tree(song));
    act(() => root.render(wrap(options.song ?? SONG)));
    return { rerender: (song: Uint8Array) => act(() => root.render(wrap(song))), engine };
}

const settle = async () => {
    await act(async () => {
        for (let i = 0; i < 6; i++) await Promise.resolve();
    });
};

const block = (init: StateWordsInit, startFrame = 0, epoch?: number) => {
    page.worker().emit({ type: 'block', epoch: epoch ?? page.worker().sent('load').at(-1)!.epoch, startFrame, frames: BLOCK, state: pmdStateWords(init) });
};

const FM1_PLAYING: StateWordsInit = {
    tracks: { [PMD_TRACK.FM1]: { key: 0x41, tone: 3, volume: 100, gate: 24, level: 16384 } },
    fmTones: { 0: { id: 3, alg: 4, fb: 5, slots: [[31, 10, 4, 7, 2, 20, 1, 2, 3, 0], [30, 9, 3, 6, 1, 21, 0, 4, 2, 1], [29, 8, 2, 5, 0, 22, 2, 6, 1, 0], [28, 7, 1, 4, 3, 23, 3, 8, 0, 1]] } },
};

const q = (selector: string) => host.querySelector<HTMLElement>(selector);
const qa = (selector: string) => [...host.querySelectorAll<HTMLElement>(selector)];
const buttonFor = (kind: 'mute' | 'solo' | 'selectChannel', channel: string) => q(`button[aria-label^="preview.fmMusic.${kind}|"][aria-label*="\\"channel\\":\\"${channel}\\""]`)!;
const click = (element: Element) => act(() => (element as HTMLElement).click());

const press = (init: KeyboardEventInit) => {
    const target = document.activeElement ?? document.body;
    act(() => {
        target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
    });
};

beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});

afterEach(() => {
    act(() => root.unmount());
    host.remove();
});

describe('the viewer opens a song', () => {
    it('loads it once and plays nothing: the sound starts only when the person starts it', async () => {
        mount();
        await settle();
        const worker = page.worker();
        expect(worker.sent('load')).toHaveLength(1);
        expect(Array.from(worker.sent('load')[0].song)).toEqual([0, 1, 2, 3]);
        expect(page.outputs).toHaveLength(1);
        // the context was made (it needs the engine's rate) and never asked to run: that is a gesture's to ask
        expect(page.outputs[0].resumed).toBe(0);
        expect(page.outputs[0].sent.filter((request) => request.type === 'play')).toEqual([]);
        runFrames(3);
        expect(page.outputs[0].resumed).toBe(0);
        expect(q('button[aria-label="preview.play"]')).not.toBeNull();
    });

    it('survives StrictMode\'s second mount: one Worker is alive, and it has the song', async () => {
        mount({ strict: true });
        await settle();
        const alive = page.workers.filter((worker) => !worker.terminated);
        expect(alive).toHaveLength(1);
        expect(alive[0].sent('load')).toHaveLength(1);
        expect(page.workers.length - alive.length).toBe(0);
    });

    it('ends the Worker and the audio output when the screen goes', async () => {
        mount();
        await settle();
        act(() => root.unmount());
        expect(page.workers.every((worker) => worker.terminated)).toBe(true);
        expect(page.outputs.every((output) => output.closed)).toBe(true);
        root = createRoot(host);
    });

    it('shows the song\'s title, composer and memo as text, and the engine and chip', async () => {
        mount();
        await settle();
        expect(q('h2')?.textContent).toBe('Beach');
        expect(host.textContent).toContain('Ian');
        expect(host.textContent).toContain('first line\nsecond line');
        expect(host.textContent).toContain('PMD');
        expect(host.textContent).toContain('YM2608');
    });

    it('shows the line an engine has to say before the song is played beside the title, for as long as the song is open, and none for an engine that has none', async () => {
        mount({ view: { songText: () => ({ title: 'Approx', composer: '', arranger: '', memo: ['a memo'], caveat: 'This is an approximation. 2 commands are not played.' }) } });
        await settle();
        const note = q('section [role="note"]');
        expect(note?.textContent).toBe('This is an approximation. 2 commands are not played.');
        // it is outside the memo, which is a closed <details>
        expect(note?.closest('details')).toBeNull();
        expect(q('h2')?.textContent).toBe('Approx');
        act(() => root.unmount());
        root = createRoot(host);
        mount();
        await settle();
        expect(q('section [role="note"]')).toBeNull();
    });

    it('titles a song that has no title by its file name', async () => {
        mount({ info: { text: [], tones: [], companions: [], core: { chip: 'ymfm', ssg: 'libopna' } } });
        await settle();
        expect(q('h2')?.textContent).toBe('LOFI3.M2');
    });
});

describe('the channels', () => {
    it('lists the eleven FMDSP shows (the extra FM3 parts and the PPZ8 only when the song uses them), each with three controls', async () => {
        mount();
        await settle();
        const labels = qa('li button[aria-label^="preview.fmMusic.selectChannel|"]').map((button) => JSON.parse(button.getAttribute('aria-label')!.split('|')[1]).channel);
        expect(labels).toEqual(['FM1', 'FM2', 'FM3', 'FM4', 'FM5', 'FM6', 'SSG1', 'SSG2', 'SSG3', 'RHY', 'PCM']);
        expect(qa('li button[aria-label^="preview.fmMusic.mute|"]')).toHaveLength(11);
        expect(qa('li button[aria-label^="preview.fmMusic.solo|"]')).toHaveLength(11);
    });

    it('names each control for what it does and carries its state in aria-pressed (the name does not change)', async () => {
        mount();
        await settle();
        for (const button of qa('ul[aria-label="preview.fmMusic.channels"] button')) {
            expect(button.getAttribute('aria-label')).toBeTruthy();
            expect(button.getAttribute('title')).toBe(button.getAttribute('aria-label'));
            expect(button.getAttribute('aria-pressed')).toMatch(/^(true|false)$/);
        }
        const mute = buttonFor('mute', 'FM1');
        const name = mute.getAttribute('aria-label');
        expect(mute.getAttribute('aria-pressed')).toBe('false');
        click(mute);
        expect(buttonFor('mute', 'FM1').getAttribute('aria-pressed')).toBe('true');
        expect(buttonFor('mute', 'FM1').getAttribute('aria-label')).toBe(name);
        click(buttonFor('mute', 'FM1'));
        expect(buttonFor('mute', 'FM1').getAttribute('aria-pressed')).toBe('false');
    });

    it('tells the engine the mask for what is muted, and the empty mask when it is not', async () => {
        mount();
        await settle();
        const masks = () => page.worker().sent('mask').map((message) => message.mask);
        expect(masks().at(-1)).toEqual({ opna: 0, ppz8: 0 });
        click(buttonFor('mute', 'FM1'));
        expect(masks().at(-1)).toEqual({ opna: 0x0001, ppz8: 0 });
        click(buttonFor('mute', 'SSG2'));
        expect(masks().at(-1)).toEqual({ opna: 0x0081, ppz8: 0 });
        click(buttonFor('mute', 'RHY'));
        expect(masks().at(-1)).toEqual({ opna: 0x7e81, ppz8: 0 });
        click(buttonFor('mute', 'FM1'));
        click(buttonFor('mute', 'SSG2'));
        click(buttonFor('mute', 'RHY'));
        expect(masks().at(-1)).toEqual({ opna: 0, ppz8: 0 });
    });

    it('solos a channel: every other one is silenced, and the solo\'s own mute is the person\'s, kept', async () => {
        mount();
        await settle();
        click(buttonFor('solo', 'FM2'));
        expect(buttonFor('solo', 'FM2').getAttribute('aria-pressed')).toBe('true');
        // the buttons of the others say they are not muted: the person did not mute them
        expect(buttonFor('mute', 'FM1').getAttribute('aria-pressed')).toBe('false');
        // everything but FM2 (0x0002) is silenced: all of the chip's bits otherwise
        expect(page.worker().sent('mask').at(-1)!.mask).toEqual({ opna: 0xffff & ~0x0002, ppz8: 0xff });
        click(buttonFor('solo', 'FM2'));
        expect(page.worker().sent('mask').at(-1)!.mask).toEqual({ opna: 0, ppz8: 0 });
    });

    it('answers FMDSP\'s keys while focus is in the viewer: a digit mutes, Shift and a digit solos, = turns them over, \\ clears', async () => {
        mount();
        await settle();
        expect(host.contains(document.activeElement)).toBe(true);
        press({ key: '1', code: 'Digit1' });
        expect(buttonFor('mute', 'FM1').getAttribute('aria-pressed')).toBe('true');
        press({ key: '7', code: 'Digit7' });
        expect(buttonFor('mute', 'SSG1').getAttribute('aria-pressed')).toBe('true');
        press({ key: '0', code: 'Digit0' });
        expect(buttonFor('mute', 'RHY').getAttribute('aria-pressed')).toBe('true');
        press({ key: '-', code: 'Minus' });
        expect(buttonFor('mute', 'PCM').getAttribute('aria-pressed')).toBe('true');
        press({ key: '@', code: 'Digit2', shiftKey: true });
        expect(buttonFor('solo', 'FM2').getAttribute('aria-pressed')).toBe('true');
        press({ key: '\\', code: 'Backslash' });
        expect(qa('li button[aria-pressed="true"]').filter((button) => /mute|solo/.test(button.getAttribute('aria-label')!))).toEqual([]);
        press({ key: '3', code: 'Digit3' });
        press({ key: '=', code: 'Equal' });
        expect(buttonFor('mute', 'FM3').getAttribute('aria-pressed')).toBe('false');
        expect(buttonFor('mute', 'FM1').getAttribute('aria-pressed')).toBe('true');
    });

    it('does not answer the keys when focus is outside the viewer: not in a field, and not on a button of the page either', async () => {
        mount();
        await settle();
        const field = document.createElement('input');
        const button = document.createElement('button');
        document.body.append(field, button);
        // typing: the keys do not fire at all
        field.focus();
        press({ key: '1', code: 'Digit1' });
        expect(buttonFor('mute', 'FM1').getAttribute('aria-pressed')).toBe('false');
        // a button elsewhere in the page is not typing: the viewer's own check is what stops them
        button.focus();
        press({ key: '1', code: 'Digit1' });
        press({ key: 'p', code: 'KeyP' });
        press({ key: 'ArrowDown', code: 'ArrowDown' });
        expect(buttonFor('mute', 'FM1').getAttribute('aria-pressed')).toBe('false');
        expect(q('aside')).not.toBeNull();
        expect(buttonFor('selectChannel', 'FM1').getAttribute('aria-pressed')).toBe('true');
        field.remove();
        button.remove();
    });

    it('clears the mutes and the open channel when another song is opened', async () => {
        const { rerender } = mount();
        await settle();
        click(buttonFor('mute', 'FM1'));
        click(buttonFor('selectChannel', 'SSG2'));
        rerender(new Uint8Array([9, 9]));
        await settle();
        expect(buttonFor('mute', 'FM1').getAttribute('aria-pressed')).toBe('false');
        expect(buttonFor('selectChannel', 'FM1').getAttribute('aria-pressed')).toBe('true');
        // the song was loaded again, and the mask is the empty one
        expect(page.worker().sent('load')).toHaveLength(2);
        expect(page.worker().sent('mask').at(-1)!.mask).toEqual({ opna: 0, ppz8: 0 });
    });

    it('adds the parts of a song that uses them: FM3\'s extra parts and a PPZ channel', async () => {
        mount({ capability: 'insecure' });
        await settle();
        block({ tracks: { [PMD_TRACK.FM3EX1]: { key: 0x30 }, [PMD_TRACK.PPZ1]: { key: 0x40 } } });
        click(q('button[aria-label="preview.fmMusic.playSilent"]')!);
        page.time.now = 0.2;
        await settle();
        runFrames(2);
        const labels = qa('li button[aria-label^="preview.fmMusic.selectChannel|"]').map((button) => JSON.parse(button.getAttribute('aria-label')!.split('|')[1]).channel);
        expect(labels).toContain('FM3-2');
        expect(labels).toContain('PPZ1');
        expect(labels.indexOf('FM3-2')).toBeLessThan(labels.indexOf('FM4'));
        // the extra part is the same chip channel: muting it is muting FM3
        click(buttonFor('mute', 'FM3-2'));
        expect(buttonFor('mute', 'FM3').getAttribute('aria-pressed')).toBe('true');
    });
});

describe('starting the sound', () => {
    it('is the button\'s and the key\'s: a click resumes the context once, and a key does the same', async () => {
        mount();
        await settle();
        block(FM1_PLAYING);
        click(q('button[aria-label="preview.play"]')!);
        await settle();
        expect(page.outputs[0].resumed).toBe(1);
        expect(page.outputs[0].sent.filter((request) => request.type === 'play')).toHaveLength(1);
        // a pause by the button, a start by the key
        click(q('button[aria-label="preview.pause"]')!);
        expect(page.outputs[0].sent.at(-1)).toEqual({ type: 'pause' });
        press({ key: 'k', code: 'KeyK' });
        await settle();
        expect(page.outputs[0].resumed).toBe(2);
    });

    it('says so while the browser has not yet let the sound start', async () => {
        mount();
        await settle();
        let allow: () => void = () => undefined;
        page.outputs[0].resume = () => new Promise<void>((resolve) => { allow = resolve; });
        click(q('button[aria-label="preview.play"]')!);
        expect(host.textContent).toContain('preview.fmMusic.resuming');
        await act(async () => {
            allow();
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(host.textContent).not.toContain('preview.fmMusic.resuming');
    });

    it('runs without sound where there is none, and says why: plain HTTP is not a context for the Worklet', async () => {
        mount({ capability: 'insecure' });
        await settle();
        expect(page.outputs).toHaveLength(0);
        expect(host.textContent).toContain('preview.fmMusic.silent.insecure');
        // the same button, named for what it does here
        expect(q('button[aria-label="preview.fmMusic.playSilent"]')).not.toBeNull();
        expect(host.textContent).toContain('preview.fmMusic.noSpectrum');
        click(q('button[aria-label="preview.fmMusic.playSilent"]')!);
        await settle();
        expect(q('button[aria-label="preview.pause"]')).not.toBeNull();
    });

    it('says a browser with no Worklet has no sound', async () => {
        mount({ capability: 'unsupported' });
        await settle();
        expect(host.textContent).toContain('preview.fmMusic.silent.unsupported');
    });

    it('says what the browser said when the audio output could not be made (an output at another rate: Safari, iOS)', async () => {
        mount({ outputFails: 'the browser made the AudioContext at 48000 Hz, not 55467 Hz' });
        await settle();
        const note = qa('[role="status"]').find((element) => element.textContent?.includes('silent.failed'));
        expect(note?.textContent).toContain('48000 Hz');
        // the sentence names the rate of the engine that is playing, not a fixed one
        expect(note?.textContent).toMatch(/"rate":\d+/);
        expect(q('button[aria-label="preview.fmMusic.playSilent"]')).not.toBeNull();
    });
});

describe('when the song cannot be played', () => {
    it('shows the engine\'s refusal as an alert, in words for the cause', async () => {
        mount({ autoLoad: false });
        await settle();
        page.worker().emit({ type: 'load-failed', epoch: page.worker().sent('load')[0].epoch, code: 'format', message: 'fm98_pmd_load gave -3' });
        await settle();
        expect(q('[role="alert"]')?.textContent).toContain('preview.fmMusic.error.format');
    });

    it('says a song the engine cut off was stopped, and the Worker is ended', async () => {
        mount({ autoLoad: false });
        await settle();
        const worker = page.worker();
        worker.emit({ type: 'load-failed', epoch: worker.sent('load')[0].epoch, code: 'stalled', message: 'cut' });
        await settle();
        expect(q('[role="alert"]')?.textContent).toContain('preview.fmMusic.error.stalled');
        expect(worker.terminated).toBe(true);
    });
});

describe('what the song names and the rhythm', () => {
    it('says which files the song names were not found, with the name decoded', async () => {
        mount({ info: { ...SONG_INFO, companions: [{ slot: 0, nameBytes: sjis('BANK'), status: 'needed' }, { slot: 1, nameBytes: sjis('OK'), status: 'loaded' }] } });
        await settle();
        const notes = qa('[role="status"]').map((element) => element.textContent);
        expect(notes.some((text) => text?.includes('preview.fmMusic.companion.needed') && text.includes('BANK'))).toBe(true);
        expect(notes.some((text) => text?.includes('OK'))).toBe(false);
    });

    it('says a P86 or a PVI that the song names is not played (by its name and extension), and says of the voice file (slot 4) the sentence of its own, with no name in it', async () => {
        mount({ info: { ...SONG_INFO, companions: [
            { slot: 0, nameBytes: sjis('BANK.P86'), status: 'unsupported' },
            { slot: 4, nameBytes: sjis('FF'), status: 'unsupported' },
        ] } });
        await settle();
        const notes = qa('[role="status"]').map((element) => element.textContent ?? '');
        expect(notes.some((text) => text.includes('preview.fmMusic.companion.unsupported') && text.includes('BANK.P86'))).toBe(true);
        const tone = notes.filter((text) => text.includes('preview.fmMusic.companion.tone'));
        expect(tone).toHaveLength(1);
        expect(tone[0]).not.toContain('FF');
        expect(notes.some((text) => text.includes('companion.unsupported') && text.includes('FF'))).toBe(false);
    });

    it('says how the rhythm sounds only once the song has used it, and in the words for how it is made', async () => {
        const cases = [
            { source: 'substitute', options: {} },
            { source: 'user', options: { rhythmRom: romOf(9) } },
            { source: 'none', options: { shipped: null } },
        ] as const;
        for (const { source, options } of cases) {
            mount({ capability: 'insecure', ...options });
            await settle();
            expect(host.textContent).not.toContain('preview.fmMusic.rhythm.');
            block({ drums: { 0: { level: 20000, playing: true } } });
            click(q('button[aria-label="preview.fmMusic.playSilent"]')!);
            page.time.now = 0.2;
            runFrames(2);
            expect(host.textContent, source).toContain(`preview.fmMusic.rhythm.${source}`);
            act(() => root.unmount());
            root = createRoot(host);
        }
    });
});

/** What `load` was given as the rhythm image, as the Worker received it. */
const loadedWith = () => {
    const loads = page.worker().sent('load');
    return loads[loads.length - 1];
};

describe('the rhythm image the song is loaded with', () => {
    it('is the bundle\'s image, every time: 8192 bytes, not left to the engine\'s memory of the last song', async () => {
        mount();
        await settle();
        const load = loadedWith();
        expect('rhythmRom' in load).toBe(true);
        expect(load.rhythmRom).toBeInstanceOf(Uint8Array);
        expect(Array.from(load.rhythmRom!)).toEqual(Array.from(SHIPPED));
    });

    it('is given again with the next song (a song loaded after another gets the image too)', async () => {
        const { rerender } = mount();
        await settle();
        rerender(new Uint8Array([7, 7, 7]));
        await settle();
        const loads = page.worker().sent('load');
        expect(loads).toHaveLength(2);
        for (const load of loads) expect(load.rhythmRom?.length).toBe(RHYTHM_ROM_SIZE);
    });

    it('waits for the bundle\'s image: the song is not loaded before it is known', async () => {
        let arrive: (rom: Uint8Array | null) => void = () => undefined;
        mount({ shipped: new Promise<Uint8Array | null>((resolve) => { arrive = resolve; }) });
        await settle();
        expect(page.workers.flatMap((worker) => worker.sent('load'))).toEqual([]);
        await act(async () => {
            arrive(SHIPPED);
            await Promise.resolve();
        });
        await settle();
        expect(loadedWith().rhythmRom?.length).toBe(RHYTHM_ROM_SIZE);
    });

    it('is the person\'s ROM when it is one: 8192 bytes that are not one value', async () => {
        const mine = romOf(42);
        mount({ rhythmRom: mine });
        await settle();
        expect(Array.from(loadedWith().rhythmRom!)).toEqual(Array.from(mine));
        expect(host.textContent).not.toContain('preview.fmMusic.rhythm.refused');
    });

    it('is the bundle\'s image again, with the reason on the screen, when the ROM is not 8192 bytes (a short file, a long one, an empty one)', async () => {
        for (const length of [8191, 8193, 100, 0]) {
            mount({ rhythmRom: new Uint8Array(length).fill(5).map((_, i) => i & 0xff) });
            await settle();
            const load = loadedWith();
            // never an empty array (it would take the image away) and never the person's short one
            expect(load.rhythmRom?.length, `${length}`).toBe(RHYTHM_ROM_SIZE);
            expect(Array.from(load.rhythmRom!)).toEqual(Array.from(SHIPPED));
            expect(host.textContent, `${length}`).toContain('preview.fmMusic.rhythm.refusedSize');
            expect(host.textContent).not.toContain('preview.fmMusic.rhythm.refusedUniform');
            act(() => root.unmount());
            root = createRoot(host);
        }
    });

    it('is the bundle\'s image again, with the reason, when every byte of the ROM is the same', async () => {
        for (const value of [0, 0x55, 0xff]) {
            mount({ rhythmRom: new Uint8Array(RHYTHM_ROM_SIZE).fill(value) });
            await settle();
            expect(Array.from(loadedWith().rhythmRom!)).toEqual(Array.from(SHIPPED));
            expect(host.textContent, `${value}`).toContain('preview.fmMusic.rhythm.refusedUniform');
            expect(host.textContent).not.toContain('preview.fmMusic.rhythm.refusedSize');
            act(() => root.unmount());
            root = createRoot(host);
        }
    });

    it('is null, said out loud, where the bundle has no image: never undefined, never an empty array; the screen says no more than the refusal', async () => {
        mount({ shipped: null, rhythmRom: new Uint8Array(10) });
        await settle();
        const load = loadedWith();
        expect('rhythmRom' in load).toBe(true);
        expect(load.rhythmRom).toBeNull();
        // the refusal does not claim a substitute that is not there
        expect(host.textContent).toContain('preview.fmMusic.rhythm.refusedSizeSilent');
        expect(host.textContent).not.toContain('preview.fmMusic.rhythm.refusedSize|');
    });
});

describe('the display follows the song', () => {
    const playedFm1 = async (options: FakePageOptions & { onRender?: () => void } = {}) => {
        mount({ capability: 'insecure', ...options });
        await settle();
        block(FM1_PLAYING);
        click(q('button[aria-label="preview.fmMusic.playSilent"]')!);
        page.time.now = 0.1;
        await settle();
    };

    const fm1Meter = () => {
        const layout = computeStageLayout(900, 11, false);
        const rects = stageContext()!.rects;
        const top = layout.headH + Math.floor((layout.rowH - layout.meter.height) / 2);
        const segs = rects.filter((rect) => rect.w === layout.meter.segW && rect.h === layout.meter.height && rect.y === top);
        const ink = groupInk('fm');
        return { lit: segs.filter((rect) => rect.color === ink.on || rect.color === '#f87171').length, segs: segs.length };
    };

    it('draws the level the state of the block in view says on the first channel\'s meter', async () => {
        await playedFm1();
        runFrames(2);
        // meterOf(16384) is 0.8746 on a 24-segment meter: 21 are lit
        expect(fm1Meter()).toEqual({ lit: 21, segs: 24 });
    });

    it('lights the key of the note and writes its numbers', async () => {
        await playedFm1();
        runFrames(2);
        const layout = computeStageLayout(900, 11, false);
        const rects = stageContext()!.rects;
        const lit = rects.filter((rect) => rect.color === groupInk('fm').on && rect.h === layout.keys.whiteH);
        // o4C+ is a black key: it is drawn short
        expect(rects.filter((rect) => rect.color === groupInk('fm').on && rect.h === layout.keys.blackH)).toHaveLength(1);
        expect(lit).toHaveLength(0);
        expect(rects.filter((rect) => rect.color === '#d0d0e0').length).toBeGreaterThan(20);
    });

    it('lets the bar fall after the song stops, and rests when it has fallen', async () => {
        await playedFm1();
        runFrames(2);
        click(q('button[aria-label="preview.pause"]')!);
        runFrames(5);
        const falling = fm1Meter().lit;
        expect(falling).toBeLessThan(21);
        expect(falling).toBeGreaterThan(0);
        runFrames(200);
        expect(fm1Meter().lit).toBe(0);
        // nothing is moving: the loop draws no more
        const before = stageContext()!.clears;
        runFrames(10);
        expect(stageContext()!.clears).toBe(before);
    });

    it('does not let the bar fall, and draws a few times a second, when less motion is asked for', async () => {
        reducedMotion = true;
        await playedFm1();
        runFrames(20);
        expect(fm1Meter().lit).toBe(21);
        // while it plays: 20 frames are a third of a second, and the canvas is drawn once or twice in them, not 20 times
        const playing = stageContext()!.clears;
        runFrames(20);
        expect(stageContext()!.clears - playing).toBeLessThanOrEqual(2);
        expect(stageContext()!.clears - playing).toBeGreaterThanOrEqual(1);
        click(q('button[aria-label="preview.pause"]')!);
        // a quarter of a second of frames: the bar is at the level of a stopped song at once
        runFrames(20);
        expect(fm1Meter().lit).toBe(0);
    });

    it('draws from the player\'s block, not from React: a frame renders no component', async () => {
        const renders = vi.fn();
        await playedFm1({ onRender: renders });
        runFrames(2);
        renders.mockClear();
        const clears = stageContext()!.clears;
        runFrames(30);
        // the canvas was drawn again and again; React did not render anything for it
        expect(stageContext()!.clears - clears).toBeGreaterThan(10);
        expect(renders).not.toHaveBeenCalled();
    });
});

describe('the tone panel', () => {
    it('lists the song\'s tones, and shows one: the operators in OP1 to OP4 order, the algorithm\'s figure, the MML', async () => {
        mount();
        await settle();
        const rows = qa('li button[aria-pressed]').filter((button) => button.textContent?.includes('preview.fmMusic.tone.toneRow'));
        expect(rows).toHaveLength(2);
        click(rows[0]);
        const table = q('table')!;
        const cells = qa('tbody tr').map((row) => [...row.querySelectorAll('th,td')].map((cell) => cell.textContent));
        expect(cells[0]).toEqual(['OP1', '31', '10', '4', '7', '2', '20', '1', '2', '3', '0']);
        // the chip's slot order is 1, 3, 2, 4: the second line is the file's third slot
        expect(cells[1][1]).toBe('29');
        expect(cells[2][1]).toBe('30');
        expect(table.textContent).toContain('TL');
        expect(q('svg[role="img"]')?.getAttribute('aria-label')).toContain('"alg":4');
        expect(q('pre[aria-label="preview.fmMusic.tone.mmlLabel"]')?.textContent).toContain('@  3 4 5');
    });

    it('follows the chip: the tone the selected channel plays now, and which channels use a song tone', async () => {
        mount({ capability: 'insecure' });
        await settle();
        block(FM1_PLAYING);
        click(q('button[aria-label="preview.fmMusic.playSilent"]')!);
        page.time.now = 0.1;
        await settle();
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 300));
        });
        expect(host.textContent).toContain('preview.fmMusic.tone.channelTone|{"channel":"FM1"}');
        expect(q('tbody tr')?.textContent).toContain('OP1');
        const row = qa('li button[aria-pressed]').find((button) => button.textContent?.includes('preview.fmMusic.tone.toneRow') && button.textContent.includes('"number":3'))!;
        expect(row.textContent).toContain('FM1');
    });

    it('shows an SSG channel\'s envelope and mixer instead of an operator table, and says the rhythm and the ADPCM have no tone table', async () => {
        mount({ capability: 'insecure' });
        await settle();
        block({ tracks: { [PMD_TRACK.SSG2]: { key: 0x50, tone: 7, ssgTone: true, ssgNoise: true } }, ssg: { 1: { newEnv: true, env: [31, 12, 5, 9], sl: 4, vol: 11, period: 238 } } });
        click(q('button[aria-label="preview.fmMusic.playSilent"]')!);
        page.time.now = 0.1;
        await settle();
        click(buttonFor('selectChannel', 'SSG2'));
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 300));
        });
        expect(host.textContent).toContain('preview.fmMusic.tone.channelTone|{"channel":"SSG2"}');
        expect(q('tbody tr')).toBeNull();
        const facts = qa('.vw-kv-key, .vw-kv-value').map((element) => element.textContent);
        expect(facts.slice(0, 10)).toEqual(['AR', '31', 'DR', '12', 'SR', '5', 'RR', '9', 'SL', '4']);
        expect(facts).toContain('238');
        expect(host.textContent).toContain('preview.fmMusic.tone.ssgTone');
        expect(host.textContent).toContain('preview.fmMusic.tone.ssgNoise');
        click(buttonFor('selectChannel', 'RHY'));
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 300));
        });
        expect(host.textContent).toContain('preview.fmMusic.tone.noneForChannel|{"channel":"RHY"}');
    });

    it('chooses a channel from its button, and with Up and Down from the keyboard', async () => {
        mount();
        await settle();
        expect(buttonFor('selectChannel', 'FM1').getAttribute('aria-pressed')).toBe('true');
        press({ key: 'ArrowDown', code: 'ArrowDown' });
        expect(buttonFor('selectChannel', 'FM2').getAttribute('aria-pressed')).toBe('true');
        press({ key: 'ArrowUp', code: 'ArrowUp' });
        press({ key: 'ArrowUp', code: 'ArrowUp' });
        expect(buttonFor('selectChannel', 'FM1').getAttribute('aria-pressed')).toBe('true');
        click(buttonFor('selectChannel', 'SSG3'));
        expect(buttonFor('selectChannel', 'SSG3').getAttribute('aria-pressed')).toBe('true');
        expect(buttonFor('selectChannel', 'FM1').getAttribute('aria-pressed')).toBe('false');
    });

    it('opens and closes with its button and with P', async () => {
        mount();
        await settle();
        const toggle = () => q('button[aria-label="preview.fmMusic.togglePanel"]')!;
        expect(toggle().getAttribute('aria-pressed')).toBe('true');
        expect(q('aside[aria-label="preview.sidePanel"]')).not.toBeNull();
        click(toggle());
        expect(toggle().getAttribute('aria-pressed')).toBe('false');
        expect(q('aside')).toBeNull();
        press({ key: 'p', code: 'KeyP' });
        expect(q('aside')).not.toBeNull();
    });

    it('is a drawer, closed at first, on a narrow viewer', async () => {
        observedWidth = 360;
        mount();
        await settle();
        expect(q('aside')).toBeNull();
        click(q('button[aria-label="preview.fmMusic.togglePanel"]')!);
        expect(q('aside[role="dialog"]')).not.toBeNull();
    });
});

describe('the position', () => {
    it('is a slider that seeks when it is moved, and the loop count steps by buttons', async () => {
        mount();
        await settle();
        const slider = q('input[type="range"]') as HTMLInputElement;
        expect(slider.disabled).toBe(false);
        expect(Number(slider.max)).toBeCloseTo(20 * 55467 / 55467, 3);
        click(q('button[aria-label="preview.fmMusic.loopsUp"]')!);
        expect(page.worker().sent('loops').at(-1)).toEqual({ type: 'loops', loops: 3 });
        click(q('button[aria-label="preview.fmMusic.loopsDown"]')!);
        click(q('button[aria-label="preview.fmMusic.loopsDown"]')!);
        expect(page.worker().sent('loops').at(-1)).toEqual({ type: 'loops', loops: 1 });
        expect((q('button[aria-label="preview.fmMusic.loopsDown"]') as HTMLButtonElement).disabled).toBe(true);
    });

    it('jumps ten seconds with the keys the video player has (the arrows stay for the files)', async () => {
        mount();
        await settle();
        block(FM1_PLAYING);
        click(q('button[aria-label="preview.play"]')!);
        await settle();
        press({ key: 'l', code: 'KeyL' });
        expect(page.worker().sent('seek').at(-1)!.sec).toBeCloseTo(10, 2);
        const before = page.worker().sent('seek').length;
        press({ key: 'ArrowRight', code: 'ArrowRight' });
        press({ key: 'ArrowLeft', code: 'ArrowLeft' });
        expect(page.worker().sent('seek')).toHaveLength(before);
    });
});


// ── the controls, one by one

/** The two canvases of the viewer: the channels', then the spectrum's. */
const canvases = () => qa('canvas[aria-hidden="true"]') as HTMLCanvasElement[];

/** The viewer in audio mode, with a song playing (the person clicked play). */
const playingWithSound = async (options: MountOptions = {}) => {
    mount(options);
    await settle();
    block(FM1_PLAYING);
    click(q('button[aria-label="preview.play"]')!);
    await settle();
};

const listButtons = () => qa('ul[aria-label="preview.fmMusic.channels"] button');
const typeInto = (input: HTMLInputElement, value: string) => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
        set.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
};
const pointer = (element: Element, type: 'pointerdown' | 'pointerup' | 'pointercancel') => act(() => { element.dispatchEvent(new Event(type, { bubbles: true })); });

describe('play, pause and stop', () => {
    it('pauses a song that plays with Space and with K, and starts it again: the key toggles, it does not only start', async () => {
        await playingWithSound();
        expect(q('button[aria-label="preview.pause"]')).not.toBeNull();
        press({ key: 'k', code: 'KeyK' });
        await settle();
        expect(q('button[aria-label="preview.play"]')).not.toBeNull();
        expect(page.outputs[0].sent.filter((request) => request.type === 'pause').length).toBeGreaterThanOrEqual(1);
        const resumes = page.outputs[0].resumed;
        press({ key: ' ', code: 'Space' });
        await settle();
        expect(q('button[aria-label="preview.pause"]')).not.toBeNull();
        expect(page.outputs[0].resumed).toBe(resumes + 1);
        press({ key: ' ', code: 'Space' });
        await settle();
        expect(q('button[aria-label="preview.play"]')).not.toBeNull();
    });

    it('stops with the stop button: the sound is paused and the song is moved to the start', async () => {
        await playingWithSound();
        const pausesBefore = page.outputs[0].sent.filter((request) => request.type === 'pause').length;
        const seeksBefore = page.worker().sent('seek').length;
        click(q('button[aria-label="preview.stop"]')!);
        await settle();
        expect(page.outputs[0].sent.filter((request) => request.type === 'pause').length).toBeGreaterThan(pausesBefore);
        const seeks = page.worker().sent('seek');
        expect(seeks).toHaveLength(seeksBefore + 1);
        expect(seeks[seeks.length - 1].sec).toBe(0);
        // it is not playing: the button offers to play
        expect(q('button[aria-label="preview.play"]')).not.toBeNull();
    });
});

describe('the position slider', () => {
    const slider = () => q('input[type="range"]') as HTMLInputElement;

    it('seeks when a drag ends, once, to where it ended, and not on the way', async () => {
        mount();
        await settle();
        const before = page.worker().sent('seek').length;
        pointer(slider(), 'pointerdown');
        typeInto(slider(), '5');
        typeInto(slider(), '6.5');
        expect(page.worker().sent('seek')).toHaveLength(before);
        pointer(slider(), 'pointerup');
        const seeks = page.worker().sent('seek');
        expect(seeks).toHaveLength(before + 1);
        expect(seeks[seeks.length - 1].sec).toBeCloseTo(6.5, 1);
    });

    it('does not seek when the drag is cancelled (a touch the browser took away), and does after it when the keys move the slider', async () => {
        mount();
        await settle();
        const before = page.worker().sent('seek').length;
        pointer(slider(), 'pointerdown');
        typeInto(slider(), '9');
        pointer(slider(), 'pointercancel');
        // a later release is nothing: there is no drag to end
        pointer(slider(), 'pointerup');
        expect(page.worker().sent('seek')).toHaveLength(before);
        // outside a drag a change is a key's: it seeks at once
        typeInto(slider(), '3');
        expect(page.worker().sent('seek')).toHaveLength(before + 1);
    });
});

describe('the canvases at another device pixel ratio', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
            frameQueue.push({ id: ++frameId, callback });
            return frameId;
        });
    });

    it('are made again when the ratio alone changes: the store is one pixel per device pixel, not left at the old ratio', async () => {
        await playingWithSound();
        runFrames(3);
        const [stage, spectrum] = canvases();
        const cssWidth = Number.parseFloat(stage.style.width);
        const cssHeight = Number.parseFloat(stage.style.height);
        expect(stage.width).toBe(Math.round(cssWidth));
        expect(spectrum.width).toBe(Math.round(Number.parseFloat(spectrum.style.width)));
        const drawn = contexts.get(stage)!.clears;
        // the monitor changes: the layout does not
        Object.defineProperty(window, 'devicePixelRatio', { value: 2, configurable: true });
        runFrames(3);
        expect(stage.width).toBe(Math.round(cssWidth * 2));
        expect(stage.height).toBe(Math.round(cssHeight * 2));
        expect(spectrum.width).toBe(Math.round(Number.parseFloat(spectrum.style.width) * 2));
        expect(Number.parseFloat(stage.style.width)).toBe(cssWidth);
        // a canvas that was set is blank: it was drawn again
        expect(contexts.get(stage)!.clears).toBeGreaterThan(drawn);
        expect(contexts.get(stage)!.rects.length).toBeGreaterThan(50);
        Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true });
        runFrames(3);
        expect(stage.width).toBe(Math.round(cssWidth));
    });
});

describe('the spectrum rests when the song does', () => {
    it('is drawn while the song plays, and a moment after it stops, and then not: no frame is asked for by it', async () => {
        await playingWithSound();
        const read = vi.spyOn(page.outputs[0].analyser, 'getByteFrequencyData');
        runFrames(5);
        const [, spectrum] = canvases();
        const while_ = contexts.get(spectrum)!.clears;
        expect(read.mock.calls.length).toBeGreaterThanOrEqual(4);
        click(q('button[aria-label="preview.pause"]')!);
        runFrames(10);
        const settled = contexts.get(spectrum)!.clears;
        expect(settled).toBeGreaterThan(while_);
        const reads = read.mock.calls.length;
        runFrames(60);
        expect(contexts.get(spectrum)!.clears).toBe(settled);
        expect(read.mock.calls.length).toBe(reads);
        // play again: it wakes
        click(q('button[aria-label="preview.play"]')!);
        await settle();
        runFrames(5);
        expect(contexts.get(spectrum)!.clears).toBeGreaterThan(settled);
        expect(read.mock.calls.length).toBeGreaterThan(reads);
    });

    it('is made again at another ratio even when it is resting: the media query of the ratio (a zoom, another monitor) wakes it', async () => {
        await playingWithSound();
        runFrames(3);
        click(q('button[aria-label="preview.pause"]')!);
        runFrames(30);
        const [, spectrum] = canvases();
        const cssWidth = Number.parseFloat(spectrum.style.width);
        expect(spectrum.width).toBe(Math.round(cssWidth));
        Object.defineProperty(window, 'devicePixelRatio', { value: 2, configurable: true });
        runFrames(5);
        // nothing woke it yet: it is resting
        expect(spectrum.width).toBe(Math.round(cssWidth));
        act(() => { [...mediaListeners].forEach((listener) => listener()); });
        runFrames(5);
        expect(spectrum.width).toBe(Math.round(cssWidth * 2));
        Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true });
    });

    it('asks for no frame at all once the screen has gone', async () => {
        await playingWithSound();
        runFrames(2);
        act(() => root.unmount());
        expect(frameQueue).toHaveLength(0);
        root = createRoot(host);
    });
});

describe('the tab stops of the channel list', () => {
    const stops = () => listButtons().filter((button) => button.tabIndex === 0);
    const rowOf = (button: HTMLElement) => button.dataset.fmRow;

    it('are three, the buttons of the open channel\'s row, and not thirty-three', async () => {
        mount();
        await settle();
        expect(listButtons()).toHaveLength(33);
        expect(stops().map((button) => [rowOf(button), button.dataset.fmColumn])).toEqual([['fm1', 'mute'], ['fm1', 'solo'], ['fm1', 'name']]);
        click(buttonFor('selectChannel', 'SSG2'));
        expect(stops().map((button) => rowOf(button))).toEqual(['ssg2', 'ssg2', 'ssg2']);
        // the others are still buttons: a pointer reaches them
        expect(listButtons().filter((button) => button.tabIndex === -1)).toHaveLength(30);
    });

    it('go to the first row when a song\'s tone is open and no channel is', async () => {
        mount();
        await settle();
        click(qa('li button[aria-pressed]').find((button) => button.textContent?.includes('preview.fmMusic.tone.toneRow'))!);
        expect(stops().map((button) => rowOf(button))).toEqual(['fm1', 'fm1', 'fm1']);
    });

    it('move with Up and Down, and the focus goes to the same button in the next row', async () => {
        mount();
        await settle();
        const solo = listButtons().find((button) => button.dataset.fmRow === 'fm1' && button.dataset.fmColumn === 'solo')!;
        solo.focus();
        expect(document.activeElement).toBe(solo);
        press({ key: 'ArrowDown', code: 'ArrowDown' });
        expect(document.activeElement).toBe(listButtons().find((button) => button.dataset.fmRow === 'fm2' && button.dataset.fmColumn === 'solo'));
        expect(buttonFor('selectChannel', 'FM2').getAttribute('aria-pressed')).toBe('true');
        press({ key: 'ArrowDown', code: 'ArrowDown' });
        press({ key: 'ArrowUp', code: 'ArrowUp' });
        expect((document.activeElement as HTMLElement).dataset.fmRow).toBe('fm2');
        expect((document.activeElement as HTMLElement).dataset.fmColumn).toBe('solo');
    });

    it('do not take the focus from elsewhere in the viewer when Up and Down choose a channel', async () => {
        mount();
        await settle();
        const root_ = q('.vw-shell')!;
        root_.focus();
        press({ key: 'ArrowDown', code: 'ArrowDown' });
        expect(buttonFor('selectChannel', 'FM2').getAttribute('aria-pressed')).toBe('true');
        expect(document.activeElement).toBe(root_);
    });
});

describe('copying and saving a tone', () => {
    const openSongTone = () => click(qa('li button[aria-pressed]').find((button) => button.textContent?.includes('preview.fmMusic.tone.toneRow'))!);
    const buttonWith = (text: string) => qa('button').find((button) => button.textContent?.includes(text));
    const withClipboard = (writeText: (text: string) => Promise<void>) => Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

    afterEach(() => {
        Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
        vi.restoreAllMocks();
    });

    it('copies the MML and the VOPM text, and says it was copied', async () => {
        const writeText = vi.fn(async () => undefined);
        withClipboard(writeText);
        mount();
        await settle();
        openSongTone();
        await act(async () => { buttonWith('preview.fmMusic.tone.copyMml')!.click(); await Promise.resolve(); await Promise.resolve(); });
        expect(writeText).toHaveBeenLastCalledWith(expect.stringMatching(/^@ {2}3 4 5\n 31 10/));
        expect(buttonWith('preview.fmMusic.tone.copied')).toBeDefined();
        await act(async () => { buttonWith('preview.fmMusic.tone.copyVopm')!.click(); await Promise.resolve(); await Promise.resolve(); });
        expect(writeText).toHaveBeenLastCalledWith(expect.stringMatching(/^@:3\nLFO:/));
    });

    it('does not say it was copied when the copy failed', async () => {
        withClipboard(async () => { throw new Error('denied'); });
        document.execCommand = vi.fn(() => false);
        mount();
        await settle();
        openSongTone();
        await act(async () => { buttonWith('preview.fmMusic.tone.copyMml')!.click(); await Promise.resolve(); await Promise.resolve(); });
        expect(buttonWith('preview.fmMusic.tone.copied')).toBeUndefined();
        expect(buttonWith('preview.fmMusic.tone.copyMml')).toBeDefined();
    });

    it('keeps the keys after a copy over plain HTTP: the field the copy makes and removes had the focus, and the viewer takes it back', async () => {
        // no clipboard API: the copy makes a field, focuses it, copies from it and removes it
        Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
        document.execCommand = vi.fn(() => true);
        mount();
        await settle();
        openSongTone();
        const button = buttonWith('preview.fmMusic.tone.copyMml')!;
        button.focus();
        await act(async () => { button.click(); await Promise.resolve(); await Promise.resolve(); });
        expect(document.execCommand).toHaveBeenCalledWith('copy');
        expect(document.activeElement).not.toBe(document.body);
        expect(host.contains(document.activeElement)).toBe(true);
        press({ key: '1', code: 'Digit1' });
        expect(buttonFor('mute', 'FM1').getAttribute('aria-pressed')).toBe('true');
    });

    it('saves every tone of the song as an .opm, named for the file, in one line however the file is named', async () => {
        const created: Blob[] = [];
        URL.createObjectURL = vi.fn((blob: Blob | MediaSource) => { created.push(blob as Blob); return 'blob:x'; });
        URL.revokeObjectURL = vi.fn();
        const clicks: { name: string; inPage: boolean }[] = [];
        vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
            clicks.push({ name: this.download, inPage: document.body.contains(this) });
        });
        mount({ filename: 'a/b\\c\nd.m2' });
        await settle();
        click(buttonWith('preview.fmMusic.tone.saveOpm')!);
        expect(clicks).toEqual([{ name: 'abc d.opm', inPage: true }]);
        expect(document.querySelector('a[download]')).toBeNull();
        expect(URL.revokeObjectURL).not.toHaveBeenCalled();
        const text = await new Promise<string>((resolve) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.readAsText(created[0]);
        });
        const names = text.split('\n').filter((line) => line.startsWith('@:'));
        expect(names).toEqual(['@:0 a/b\\c d.m2 #3', '@:1 a/b\\c d.m2 #5']);
    });
});

describe('what is said while the song loads', () => {
    it('is in the ink of the lit stage it is on: not a chrome colour that sinks into the dark ground', async () => {
        mount({ autoLoad: false });
        await settle();
        const note = qa('.status-pane').find((element) => element.textContent === 'preview.fmMusic.loading')!;
        expect(note).toBeDefined();
        expect(note.className).toMatch(/\bstatus-pane--on-media\b/);
    });
});

describe('a file that holds several songs (GME) and a song that names its voices', () => {
    // the wrapper's layout of the state words (fmgme_layout): the page reads a block's voices by it
    const GME_META: FmEngineMeta = {
        id: 'gme',
        sampleRate: 44100,
        stateLayout: { stateWords: 304, headerWords: 16, voiceOff: 16, voiceStride: 8, voiceMax: 32, spcOff: 272, spcWords: 32, renderMax: 8192, skipMax: 220500, songMax: 4194304, poolMax: 4194304, textLines: 16, sampleRate: 44100 },
    };

    const GME_INFO: FmSongInfo = {
        text: [sjis('Stage'), sjis('Composer'), sjis('Game'), sjis('Nintendo NES'), null, null, null, sjis('NSF'), ...Array(8).fill(null), sjis('Square 1'), sjis('Square 2')],
        tones: [],
        companions: [],
        tracks: { count: 3, current: 0 },
    };

    function mountGme(options: { info?: FmSongInfo } = {}) {
        page = fakePage({ info: options.info ?? GME_INFO, infoFor: undefined, engine: GME_META });
        const engine = createGmeView(() => page.env);
        act(() => root.render(<ShortcutProvider><FmMusicViewer engine={engine} song={SONG} filename="GAME.NSF" /></ShortcutProvider>));
    }

    it('shows the track and steps by buttons: each step loads the song again with the track', async () => {
        mountGme();
        await settle();
        expect(page.worker().sent('load')).toHaveLength(1);
        expect(page.worker().sent('load')[0].track).toBeUndefined();
        expect(q('output[aria-label="preview.fmMusic.track"]')!.textContent).toBe('1 / 3');
        expect((q('button[aria-label="preview.fmMusic.trackPrevious"]') as HTMLButtonElement).disabled).toBe(true);
        click(q('button[aria-label="preview.fmMusic.trackNext"]')!);
        await settle();
        expect(page.worker().sent('load')).toHaveLength(2);
        expect(page.worker().sent('load')[1].track).toBe(1);
    });

    it('shows no track control for a file of one song (the other engines\')', async () => {
        mount();
        await settle();
        expect(q('output[aria-label="preview.fmMusic.track"]')).toBeNull();
        mountGme({ info: { ...GME_INFO, tracks: { count: 1, current: 0 } } });
        await settle();
        expect(q('output[aria-label="preview.fmMusic.track"]')).toBeNull();
    });

    it('lists the voice by the name the song gives it, once it has sounded', async () => {
        mountGme();
        await settle();
        const words = new Uint32Array(304);
        words[7] = 2;
        words[16 + 1] = 57;
        words[16 + 2] = 1;
        words[16 + 3] = 0xffffffff;
        words[16 + 4] = 0xffffffff;
        words[24 + 1] = 0xffffffff;
        words[24 + 3] = 0xffffffff;
        words[24 + 4] = 0xffffffff;
        page.worker().emit({ type: 'block', epoch: page.worker().sent('load').at(-1)!.epoch, startFrame: 0, frames: BLOCK, state: words });
        click(q('button[aria-label="preview.fmMusic.play"]') ?? q('button[aria-label="preview.play"]')!);
        runFrames(3);
        await settle();
        expect(q('button[aria-label^="preview.fmMusic.mute|"][aria-label*="Square 1"]')).not.toBeNull();
        expect(q('button[aria-label^="preview.fmMusic.mute|"][aria-label*="Square 2"]')).toBeNull();
    });
});
