// @vitest-environment jsdom
import { StrictMode, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ShortcutProvider } from '../../../../../../shortcuts';
import FmVoiceViewer from '../FmVoiceViewer';
import { createSyxView } from '../syxView';
import type { SyxFamily } from '../syxSniff';
import { fakePage, type FakePage, type FakePageOptions } from './fakeEnvironment';
import { voiceBuilder, type VoiceBuilder } from './syxFixtures';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The words of the screen are its translation keys (and the values they are given), so a test names the state.
vi.mock('react-i18next', () => {
    const t = (key: string, values?: Record<string, unknown>) => (values ? `${key}|${JSON.stringify(values)}` : key);
    return { useTranslation: () => ({ t }) };
});

let host: HTMLDivElement;
let root: Root;
let page: FakePage;
let b: VoiceBuilder;

beforeEach(async () => {
    b = await voiceBuilder();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    vi.stubGlobal('requestAnimationFrame', () => 0);
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
});

afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

function mount(family: SyxFamily, song: Uint8Array, options: FakePageOptions & { strict?: boolean } = {}) {
    page = fakePage(options);
    const engine = createSyxView(family, () => page.env);
    const tree = (bytes: Uint8Array) => (
        <ShortcutProvider>
            <FmVoiceViewer engine={engine} song={bytes} filename="bank.syx" noticesId="syx" />
        </ShortcutProvider>
    );
    act(() => root.render(options.strict ? <StrictMode>{tree(song)}</StrictMode> : tree(song)));
    return { rerender: (bytes: Uint8Array) => act(() => root.render(tree(bytes))) };
}

const settle = async () => {
    await act(async () => {
        for (let i = 0; i < 8; i++) await Promise.resolve();
    });
};

const q = (selector: string) => host.querySelector<HTMLElement>(selector);
const qa = (selector: string) => [...host.querySelectorAll<HTMLElement>(selector)];
const key = (name: string) => q(`button[aria-label="${name}"]`)!;
const keys = () => qa('button[aria-label^="C"], button[aria-label^="D"], button[aria-label^="E"], button[aria-label^="F"], button[aria-label^="G"], button[aria-label^="A"], button[aria-label^="B"]').filter((el) => /^[A-G]#?\d$/.test(el.getAttribute('aria-label') ?? ''));
const pointer = (target: Element, type: 'pointerdown' | 'pointerup' | 'pointercancel', pointerId = 1) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'pointerId', { value: pointerId });
    act(() => {
        target.dispatchEvent(event);
    });
};
const inputs = () => page.worker().sent('input').map((m) => m.input);

const dx7Bank = () => b.bulkDump('dx7', Array.from({ length: 32 }, (_, i) => b.dx7Voice({ name: `VOICE ${i + 1}`, algorithm: i })));

describe('the voice viewer', () => {
    it('lists the bank\'s voices by name, opens the first, and shows its operators and how they are joined', async () => {
        mount('dx7', dx7Bank());
        await settle();
        const names = qa('nav button').map((el) => el.textContent);
        expect(names).toHaveLength(32);
        expect(names[0]).toBe('1VOICE 1');
        expect(names[31]).toBe('32VOICE 32');
        expect(qa('nav button')[0].getAttribute('aria-pressed')).toBe('true');
        expect(q('h3')?.textContent).toBe('VOICE 1');
        // six operators, the last first as the DX7's screen has them, and the carriers of algorithm 1
        expect(qa('tbody tr').map((row) => row.querySelector('th')?.textContent)).toEqual(['OP1', 'OP2', 'OP3', 'OP4', 'OP5', 'OP6']);
        expect(host.textContent).toContain('preview.fmVoices.carriers|{"ops":"OP3 OP1"}');
        expect(host.textContent).toContain('OP6 → OP5');
        expect(host.textContent).toContain('preview.fmVoices.bank|{"n":1,"channel":1}');
    });

    it('lists the four-operator voices, with the diagram of the algorithm, the operators in the dump\'s order and what is approximate', async () => {
        mount('tx81z', b.bulkDump('tx81z', Array.from({ length: 32 }, (_, i) => b.tx81zVoice({ name: `TX ${i + 1}`, algorithm: i % 8 }))));
        await settle();
        expect(qa('nav button')).toHaveLength(32);
        expect(q('svg[role="img"]')).not.toBeNull();
        expect(qa('tbody tr').map((row) => row.querySelector('th')?.textContent)).toEqual(['OP1', 'OP2', 'OP3', 'OP4']);
        expect(host.textContent).toContain('preview.fmVoices.approximate4');
        expect(host.textContent).toContain('preview.fmVoices.diagramNote4');
        act(() => qa('nav button')[4].click());
        expect(q('svg[role="img"]')?.getAttribute('aria-label')).toContain('"n":5');
    });

    it('has keys that wait for the voice to be loaded, and a hint when they do not', async () => {
        mount('dx7', dx7Bank(), { autoLoad: false });
        await settle();
        expect(keys()).toHaveLength(25);
        expect(keys().every((el) => (el as HTMLButtonElement).disabled)).toBe(true);
        expect(host.textContent).toContain('preview.fmVoices.keyboardWaiting');
        pointer(key('C2'), 'pointerdown');
        expect(inputs()).toEqual([]);
        act(() => page.worker().emit({ type: 'loaded', epoch: page.worker().sent('load').at(-1)!.epoch, info: { text: [], tones: [], companions: [] }, measure: { result: 'budget', frames: 0, loopFrame: null } }));
        expect(keys().every((el) => !(el as HTMLButtonElement).disabled)).toBe(true);
        expect(host.textContent).toContain('preview.fmVoices.keyboardHint');
    });

    it('sends the bank to the engine once, as the file is (the engine reads it), and starts nothing by itself', async () => {
        const song = dx7Bank();
        mount('dx7', song, { strict: true });
        await settle();
        const loads = page.worker().sent('load');
        expect(loads.at(-1)?.song).toEqual(song);
        expect(page.outputs.every((output) => output.resumed === 0)).toBe(true);
        expect(inputs()).toEqual([]);
    });

    it('plays a key while it is held: a press starts the sound and gives the note, a release lets it go', async () => {
        mount('dx7', dx7Bank());
        await settle();
        pointer(key('C2'), 'pointerdown');
        await settle();
        expect(inputs()).toEqual([{ kind: 'note-on', note: 48, velocity: 100 }]);
        expect(page.outputs[0].resumed).toBe(1);
        expect(key('C2').getAttribute('aria-pressed')).toBe('true');
        pointer(key('C2'), 'pointerup');
        expect(inputs().at(-1)).toEqual({ kind: 'note-off', note: 48 });
        expect(key('C2').getAttribute('aria-pressed')).toBe('false');
        // the top of the keyboard, a black key
        pointer(key('C#3'), 'pointerdown');
        pointer(key('C#3'), 'pointercancel');
        expect(inputs().slice(-2)).toEqual([{ kind: 'note-on', note: 61, velocity: 100 }, { kind: 'note-off', note: 61 }]);
        pointer(key('C4'), 'pointerdown');
        expect(inputs().at(-1)).toEqual({ kind: 'note-on', note: 72, velocity: 100 });
    });

    it('takes a key once however many presses come to it, and a finger can only let go of the key it pressed', async () => {
        mount('dx7', dx7Bank());
        await settle();
        pointer(key('E2'), 'pointerdown', 1);
        pointer(key('E2'), 'pointerdown', 2);
        expect(inputs()).toEqual([{ kind: 'note-on', note: 52, velocity: 100 }]);
        pointer(key('E2'), 'pointerup', 2);
        expect(inputs()).toHaveLength(1);
        pointer(key('E2'), 'pointerup', 1);
        expect(inputs()).toHaveLength(2);
        // two keys with two fingers
        pointer(key('C2'), 'pointerdown', 1);
        pointer(key('G2'), 'pointerdown', 2);
        pointer(key('C2'), 'pointerup', 1);
        expect(inputs().slice(-3)).toEqual([{ kind: 'note-on', note: 48, velocity: 100 }, { kind: 'note-on', note: 55, velocity: 100 }, { kind: 'note-off', note: 48 }]);
        expect(key('G2').getAttribute('aria-pressed')).toBe('true');
    });

    it('plays a key from the keyboard of the machine: Enter and Space on a key that has focus, once while it is held, and lets go when focus leaves', async () => {
        mount('tx81z', b.bulkDump('tx81z', [b.tx81zVoice({ name: 'T' })]));
        await settle();
        const c = key('C2');
        const down = (init: KeyboardEventInit) => act(() => { c.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })); });
        const up = (init: KeyboardEventInit) => act(() => { c.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, cancelable: true, ...init })); });
        down({ key: 'Enter' });
        down({ key: 'Enter', repeat: true });
        expect(inputs()).toEqual([{ kind: 'note-on', note: 48, velocity: 100 }]);
        up({ key: 'Enter' });
        expect(inputs().at(-1)).toEqual({ kind: 'note-off', note: 48 });
        down({ key: ' ' });
        act(() => { c.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
        act(() => { c.blur(); });
        down({ key: 'a' });
        const counted = inputs().length;
        up({ key: 'a' });
        expect(inputs()).toHaveLength(counted);
    });

    it('chooses a voice: the engine is told which, and the keys that were held are let go of by it (the screen forgets them)', async () => {
        mount('dx7', dx7Bank());
        await settle();
        pointer(key('C2'), 'pointerdown');
        act(() => qa('nav button')[2].click());
        expect(inputs().at(-1)).toEqual({ kind: 'voice', index: 2 });
        expect(key('C2').getAttribute('aria-pressed')).toBe('false');
        expect(q('h3')?.textContent).toBe('VOICE 3');
        // the key's release after that is not a note off for a note the engine let go of
        const count = inputs().length;
        pointer(key('C2'), 'pointerup');
        expect(inputs()).toHaveLength(count);
    });

    it('has a list that waits for the engine as the keys do: a voice chosen before the engine has the bank would be one the engine never heard of', async () => {
        mount('dx7', dx7Bank(), { autoLoad: false });
        await settle();
        expect(qa('nav button').every((el) => (el as HTMLButtonElement).disabled)).toBe(true);
        act(() => qa('nav button')[3].click());
        expect(inputs()).toEqual([]);
        expect(q('h3')?.textContent).toBe('VOICE 1');
        const epoch = page.worker().sent('load').at(-1)!.epoch;
        act(() => page.worker().emit({ type: 'loaded', epoch, info: { text: [], tones: [], companions: [] }, measure: { result: 'budget', frames: 0, loopFrame: null } }));
        expect(qa('nav button').every((el) => !(el as HTMLButtonElement).disabled)).toBe(true);
    });

    it('tells the engine the voice the screen has chosen when the bank is loaded again (the engine plays the first one after a load)', async () => {
        const { rerender } = mount('dx7', dx7Bank());
        await settle();
        act(() => qa('nav button')[6].click());
        expect(inputs().at(-1)).toEqual({ kind: 'voice', index: 6 });
        const before = inputs().length;
        // the viewer is given another file of the same kind: the bank is loaded again, and its load finishes with a new `info`
        rerender(b.bulkDump('dx7', Array.from({ length: 32 }, (_, i) => b.dx7Voice({ name: `OTHER ${i + 1}` }))));
        await settle();
        expect(page.worker().sent('load')).toHaveLength(2);
        expect(inputs().slice(before)).toEqual([{ kind: 'voice', index: 6 }]);
    });

    describe('a key that is held is let go when the release may not come', () => {
        const press = (name: string) => pointer(key(name), 'pointerdown');
        const heldKeys = () => keys().filter((el) => el.getAttribute('aria-pressed') === 'true').map((el) => el.getAttribute('aria-label'));

        it('when the window loses focus, when the page is hidden and when it is left: all the notes are let go and the keys are up', async () => {
            for (const trigger of [
                () => window.dispatchEvent(new Event('blur')),
                () => window.dispatchEvent(new Event('pagehide')),
                () => {
                    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
                    document.dispatchEvent(new Event('visibilitychange'));
                    Reflect.deleteProperty(document, 'visibilityState');
                },
            ]) {
                act(() => root.unmount());
                root = createRoot(host);
                mount('dx7', dx7Bank());
                await settle();
                press('C2');
                press('E2');
                expect(heldKeys()).toEqual(['C2', 'E2']);
                const count = inputs().length;
                act(() => trigger());
                expect(inputs().slice(count)).toEqual([{ kind: 'all-off' }]);
                expect(heldKeys()).toEqual([]);
            }
        });

        it('says nothing when nothing is held, and the page being shown again is no release', async () => {
            mount('dx7', dx7Bank());
            await settle();
            act(() => window.dispatchEvent(new Event('blur')));
            expect(inputs()).toEqual([]);
            press('C2');
            Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
            act(() => document.dispatchEvent(new Event('visibilitychange')));
            Reflect.deleteProperty(document, 'visibilityState');
            expect(heldKeys()).toEqual(['C2']);
        });

        it('when the keys go disabled under a finger (the engine failed): the screen lets go of them', async () => {
            mount('tx81z', b.bulkDump('tx81z', [b.tx81zVoice({ name: 'T' })]));
            await settle();
            press('A2');
            expect(heldKeys()).toEqual(['A2']);
            act(() => page.worker().emit({ type: 'error', epoch: -1, code: 'worker', message: 'the engine failed' }));
            expect(keys().every((el) => (el as HTMLButtonElement).disabled)).toBe(true);
            expect(heldKeys()).toEqual([]);
        });

        it('stops listening when the viewer goes', async () => {
            mount('dx7', dx7Bank());
            await settle();
            press('C2');
            const worker = page.worker();
            act(() => root.unmount());
            const before = worker.sent('input').length;
            act(() => window.dispatchEvent(new Event('blur')));
            expect(worker.sent('input')).toHaveLength(before);
            root = createRoot(host);
        });
    });

    it('does not fail the page when the audio context cannot be started by a key', async () => {
        mount('dx7', dx7Bank());
        await settle();
        page.outputs[0].resume = async () => {
            throw new Error('the context cannot start');
        };
        pointer(key('C2'), 'pointerdown');
        await settle();
        expect(inputs()).toEqual([{ kind: 'note-on', note: 48, velocity: 100 }]);
    });

    it('says what was wrong with the file, and what it brought into range', async () => {
        const dump = dx7Bank();
        dump[dump.length - 2] ^= 0x33;
        dump[6 + 14] = 120; // the first voice's OP6 output level
        mount('dx7', dump);
        await settle();
        expect(host.textContent).toContain('preview.fmVoices.problem.checksum|{"offset":0}');
        expect(host.textContent).toContain('preview.fmVoices.checksumBad');
        expect(host.textContent).toMatch(/preview\.fmVoices\.warnings\|\{"count":\d+,"fields":"[^"]*OP6 OUT/);
    });

    it('shows a file with nothing it can read as the sentence of why, and starts no engine', async () => {
        mount('dx7', Uint8Array.of(0xf0, 0x43, 0x00, 0x09, 0x20, 0x00, 0xf7));
        await settle();
        expect(host.textContent).toBe('preview.fmVoices.error.noVoices');
        expect(page.workers).toHaveLength(0);
    });

    it('does not break the page when the engine cannot start: the voices are still shown', async () => {
        mount('dx7', dx7Bank(), { capability: 'insecure' });
        await settle();
        expect(qa('nav button')).toHaveLength(32);
        expect(host.textContent).toContain('preview.fmMusic.silent.insecure');
    });
});
