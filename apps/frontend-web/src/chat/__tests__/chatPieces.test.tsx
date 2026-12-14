// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import CapabilityGuide from '../CapabilityGuide';
import ChatHeader from '../ChatHeader';
import ChatThreadView from '../ChatThreadView';
import MiniAudioPlayer from '../MiniAudioPlayer';
import { resources } from '../locales';
import { WithChatHost } from '../testing/WithChatHost';

// The small parts that stopped being the kit's in U1c3 (chat-ui-standalone-2026-11-14.md): the header's menu button
// and the audio player's play button, which were the kit's classes written for every header and player of every app,
// and the two scrolling boxes, which were the kit's scrollbar on a class. Each is the chat's own and is told by what
// it says (its name, its state), by no class of the kit's or the host's.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
    class Observer { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } }
    Object.assign(globalThis, { ResizeObserver: Observer, IntersectionObserver: Observer });
    // jsdom draws no canvas: the player's bars are drawn into none.
    HTMLCanvasElement.prototype.getContext = (() => null) as never;
    window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as typeof window.matchMedia;
});

let mount: HTMLElement;
let root: Root;

beforeEach(() => {
    document.body.replaceChildren();
    mount = document.createElement('div');
    document.body.append(mount);
    root = createRoot(mount);
});

afterEach(async () => {
    await act(async () => root.unmount());
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

const MODULE_NAME = /^(?:_[A-Za-z0-9-]+_[A-Za-z0-9]{4,}|lucide(?:-[a-z0-9-]+)?|chat-(?:ctl|hv|lightbox)-[a-z0-9-]+)$/;
const classesIn = (element: Element) => [element, ...element.querySelectorAll('*')].flatMap((node) => [...node.classList]);
const draw = (element: React.ReactNode) => act(async () => root.render(<WithChatHost>{element}</WithChatHost>));
const i18n = createInstance();
void i18n.init({ lng: 'en', resources: { en: { translation: resources.en } } });

describe('the header\'s menu button', () => {
    const header = (onMenuClick?: () => void) => draw(
        <ChatHeader onMenuClick={onMenuClick} sessionTitle="First" onOpenSessions={() => undefined} onNewConversation={() => undefined} compact={false} />,
    );
    const menu = () => mount.querySelector<HTMLButtonElement>('button[aria-label="chat.ui.common.openMenu"]');

    it('is there when the app gave `onMenuClick`, named for what it opens, and calls it', async () => {
        const open = vi.fn();
        await header(open);
        expect(menu()).not.toBeNull();
        expect(menu()!.getAttribute('title')).toBe('chat.ui.common.openMenu');
        expect(menu()!.getAttribute('type')).toBe('button');
        act(() => menu()!.click());
        expect(open).toHaveBeenCalledTimes(1);
    });

    it('is not there without it, and is the first thing in the header', async () => {
        await header();
        expect(menu()).toBeNull();
        await header(() => undefined);
        expect(mount.querySelector('header')!.firstElementChild).toBe(menu());
    });

    it('wears CSS Modules\' names only: none of the kit\'s (`ui-drawer-button`, `glass`) nor the host\'s (`mobile-only-flex`) a page\'s sheet could decide the look or the display of', async () => {
        await header(() => undefined);
        expect(classesIn(menu()!).filter((name) => !MODULE_NAME.test(name))).toEqual([]);
        expect(classesIn(menu()!).length).toBeGreaterThan(2);
    });
});

describe('the header\'s toggle for the list beside a work area', () => {
    const header = (listShown?: boolean, onToggleList?: () => void) => draw(
        <ChatHeader sessionTitle="First" onOpenSessions={() => undefined} onNewConversation={() => undefined} compact={false} listShown={listShown} onToggleList={onToggleList} />,
    );
    const toggle = () => mount.querySelector<HTMLButtonElement>('button[aria-label="chat.sessions.open"][aria-pressed]');

    it('is not there without a work area', async () => {
        await header(undefined, () => undefined);
        expect(toggle()).toBeNull();
    });

    it('says whether the column is out, and asks for it', async () => {
        const flip = vi.fn();
        await header(false, flip);
        expect(toggle()!.getAttribute('aria-pressed')).toBe('false');
        expect(toggle()!.getAttribute('title')).toBe('chat.sessions.open');
        act(() => toggle()!.click());
        expect(flip).toHaveBeenCalledTimes(1);
        await header(true, flip);
        expect(toggle()!.getAttribute('aria-pressed')).toBe('true');
    });
});

describe('the audio player handing its sound to the app\'s larger player', () => {
    // chat-mini-player-seamless-2026-12-15.md: the larger player goes on from where this one was, and gives the place back.
    class QuietContext {
        destination = {};
        createMediaElementSource() { return { connect() {} }; }
        createAnalyser() { return { fftSize: 0, smoothingTimeConstant: 0, frequencyBinCount: 8, connect() {} }; }
        resume() { return Promise.resolve(); }
        close() { return Promise.resolve(); }
    }
    const expandButton = () => mount.querySelector<HTMLButtonElement>('button[aria-label="Open big"]');

    it('has no button without a larger player', async () => {
        await draw(<MiniAudioPlayer src="/a.wav" name="a.wav" />);
        expect(expandButton()).toBeNull();
    });

    it('stops and hands over where it was and whether it played, then takes the place back', async () => {
        const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());
        const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
        Object.assign(window, { AudioContext: QuietContext });
        const onExpand = vi.fn();
        await draw(<MiniAudioPlayer src="/a.wav" name="a.wav" expand={{ label: 'Open big', onExpand }} />);
        const element = mount.querySelector('audio')!;
        Object.defineProperty(element, 'paused', { configurable: true, value: false });
        element.currentTime = 42.5;
        await act(async () => { expandButton()!.click(); });
        expect(pause).toHaveBeenCalledTimes(1);
        expect(onExpand).toHaveBeenCalledTimes(1);
        expect(onExpand.mock.calls[0][0]).toEqual({ seconds: 42.5, playing: true });
        const resume = onExpand.mock.calls[0][1] as (at: { seconds: number; playing: boolean }) => void;
        await act(async () => { resume({ seconds: 61, playing: true }); });
        expect(element.currentTime).toBe(61);
        expect(play).toHaveBeenCalledTimes(1);
        await act(async () => { resume({ seconds: 70, playing: false }); });
        expect(element.currentTime).toBe(70);
        expect(play).toHaveBeenCalledTimes(1);
    });
});

describe('the audio player\'s play button', () => {
    const player = () => draw(<MiniAudioPlayer src="/a.wav" name="a.wav" />);
    const toggle = () => mount.querySelector<HTMLButtonElement>('button[aria-label="chat.ui.media.play"], button[aria-label="chat.ui.media.pause"]')!;

    it('says play, becomes pause while it plays and play again when it pauses, in the chat\'s own words', async () => {
        const audio = HTMLMediaElement.prototype;
        vi.spyOn(audio, 'play').mockImplementation(() => Promise.resolve());
        vi.spyOn(audio, 'pause').mockImplementation(() => undefined);
        await player();
        expect(toggle().getAttribute('aria-label')).toBe('chat.ui.media.play');
        expect(toggle().getAttribute('title')).toBe('chat.ui.media.play');
        const element = mount.querySelector('audio')!;
        Object.defineProperty(element, 'paused', { configurable: true, value: true });
        await act(async () => { element.dispatchEvent(new Event('play')); });
        expect(toggle().getAttribute('aria-label')).toBe('chat.ui.media.pause');
        await act(async () => { element.dispatchEvent(new Event('pause')); });
        expect(toggle().getAttribute('aria-label')).toBe('chat.ui.media.play');
    });

    it('plays when it is pressed while paused, and pauses when it is pressed while playing', async () => {
        const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());
        const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
        // jsdom has no sound: a context that does nothing, for the analyser the player puts in front of it.
        class QuietContext {
            destination = {};
            createMediaElementSource() { return { connect() {} }; }
            createAnalyser() { return { fftSize: 0, smoothingTimeConstant: 0, frequencyBinCount: 8, connect() {} }; }
            resume() { return Promise.resolve(); }
            close() { return Promise.resolve(); }
        }
        Object.assign(window, { AudioContext: QuietContext });
        await player();
        const element = mount.querySelector('audio')!;
        Object.defineProperty(element, 'paused', { configurable: true, value: true });
        await act(async () => { toggle().click(); });
        expect(play).toHaveBeenCalledTimes(1);
        expect(pause).not.toHaveBeenCalled();
        Object.defineProperty(element, 'paused', { configurable: true, value: false });
        await act(async () => { toggle().click(); });
        expect(pause).toHaveBeenCalledTimes(1);
        expect(play).toHaveBeenCalledTimes(1);
    });

    it('wears CSS Modules\' names only, and fills its glyph from the button\'s own colour', async () => {
        await player();
        expect(classesIn(toggle()).filter((name) => !MODULE_NAME.test(name))).toEqual([]);
        expect(toggle().querySelector('svg')!.getAttribute('fill')).toBe('currentColor');
        expect(toggle().style.width).toBe('');
    });
});

describe('the scrolling boxes', () => {
    it('keeps the conversation in a box with its scroller and no scrollbar class of the kit\'s', async () => {
        await draw(<ChatThreadView messages={[]} older={{ has: false, load: () => undefined }}><div data-testid="row" /></ChatThreadView>);
        const row = mount.querySelector('[data-testid="row"]')!;
        const scroller = row.parentElement!;
        expect(scroller.getAttribute('tabindex')).toBe('-1');
        const box = scroller.parentElement!;
        expect(box.parentElement).toBe(mount);
        expect(classesIn(box).filter((name) => !MODULE_NAME.test(name))).toEqual([]);
        // The box is what is in the layout (its own class next to the scroll area's), the scroller what holds the rows.
        expect(box.classList.length).toBe(2);
        expect(scroller.classList.length).toBe(2);
    });

    it('keeps "what it can do" in a box with its scroller too', async () => {
        await act(async () => root.render(<I18nextProvider i18n={i18n}><WithChatHost><CapabilityGuide /></WithChatHost></I18nextProvider>));
        const box = mount.firstElementChild!;
        const scroller = box.firstElementChild!;
        expect(scroller.children.length).toBeGreaterThan(0);
        expect(classesIn(mount).filter((name) => !MODULE_NAME.test(name))).toEqual([]);
        expect(box.classList.length).toBe(2);
        expect(scroller.classList.length).toBe(2);
    });
});
