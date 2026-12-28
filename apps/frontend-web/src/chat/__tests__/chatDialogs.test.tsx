// @vitest-environment jsdom
import { act, useRef, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatPreferences } from '../types/chatApi.generated';
import CameraCaptureDialog from '../CameraCaptureDialog';
import ChatInstructionsDialog from '../ChatInstructionsDialog';
import ChatScoreDialog from '../ChatScoreDialog';
import ChatSessionList from '../ChatSessionList';
import SimulationCard from '../SimulationCard';
import { ChatLayerContext, useChatLayer } from '../chatLayer';
import type { ChatAttachment } from '../chatTypes';
import type { ChatSessionSummary } from '../chatSessionsApi';
import { MAX_SCORE_BYTES } from '../scoreLimits';
import { fakeChatHost } from '../testing/fakeChatHost';
import { fakeChatTransport } from '../testing/fakeChatTransport';
import { WithChatHost } from '../testing/WithChatHost';

// What every one of the chat's dialogs does while it is open, held in one place: it is drawn on the
// chat's layer, the page behind it is out of reach and given back, focus goes in and comes back,
// Escape closes the one on top and only that, the keys it is typed are not the page's, and nothing
// it is made of is a name the host's own stylesheet could meet. The dialogs are the four of the
// chat (instructions, camera, score, the enlarged simulation), the list of conversations when it
// is a drawer, and the confirm it asks before a conversation is deleted. How it reads in a real
// browser (the keys that reach `window`, a click on a backdrop, focus after it) is
// examples/modalLayerCheck.mjs; what the modal layer itself holds is ui/__tests__/modalLayer.test.tsx.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
    window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as typeof window.matchMedia;
    class Observer { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } }
    Object.assign(globalThis, { ResizeObserver: Observer, IntersectionObserver: Observer });
});

const prefs: ChatPreferences = { custom_instructions: '', enabled: true, max_chars: 100, prompt_section: '' };
const transport = fakeChatTransport({
    getPreferences: async () => prefs,
    readUrl: async () => new TextEncoder().encode('<canvas></canvas>').buffer as ArrayBuffer,
    searchSessions: async () => [],
});

const score: ChatAttachment = { id: 'a1', name: 'song.abc', size: MAX_SCORE_BYTES + 1, mime: 'text/vnd.abc', kind: 'text' } as unknown as ChatAttachment;
const sessions: ChatSessionSummary[] = [{
    id: 's1', title: 'First', title_overridden: false, model_id: null, pinned: false, last_prompt_tokens: null, last_context_length: null,
    created_at: 1, updated_at: 1, message_count: 0, preview: null, unread: false, writable_places: [],
}];

/** The keys the app's own handler above the chat heard (see `Chat`). */
const heardAbove: string[] = [];

let page: HTMLElement;
let trigger: HTMLButtonElement;
let mount: HTMLElement;
let root: Root;

/** A chat's box and its layer, as `AIChat` makes them, around what a test draws. */
const Chat = ({ children }: { children: ReactNode }) => {
    const box = useRef<HTMLDivElement>(null);
    const layer = useChatLayer({ theme: 'dark', box });
    return (
        // What the app's own tree holds above the chat hears a key that goes up through React, a portal's too.
        <div ref={box} onKeyDown={(event) => { heardAbove.push(event.key); }}>
            <ChatLayerContext.Provider value={layer}>{children}</ChatLayerContext.Provider>
        </div>
    );
};

const draw = async (element: ReactNode) => {
    await act(async () => root.render(
        <WithChatHost host={fakeChatHost({ simulationPage: '/simulation-host.html' })} transport={transport}><Chat>{element}</Chat></WithChatHost>,
    ));
};

beforeEach(() => {
    document.body.replaceChildren();
    page = document.createElement('div');
    page.id = 'root';
    trigger = document.createElement('button');
    trigger.textContent = 'open';
    mount = document.createElement('div');
    page.append(trigger, mount);
    document.body.append(page);
    trigger.focus();
    heardAbove.length = 0;
    root = createRoot(mount);
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: () => new Promise(() => undefined) }, configurable: true });
});

afterEach(async () => {
    await act(async () => root.unmount());
    document.body.replaceChildren();
    for (const name of ['data-chat-scroll-lock', 'data-chat-scroll-was', 'style']) document.documentElement.removeAttribute(name);
});

/** What a CSS Module's class is called here: `_name_hash`. The icons' own (`lucide`, `lucide-x`) are the icon library's, on an `svg`. */
const MODULE_NAME = /^(?:_[A-Za-z0-9-]+_[A-Za-z0-9]{4,}|lucide(?:-[a-z0-9-]+)?|chat-(?:ctl|hv|lightbox)-[a-z0-9-]+)$/;
const layer = () => document.querySelector<HTMLElement>('[data-ai-chat-layer]')!;
const dialogs = () => [...document.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"]')];
const buttonNamed = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find((candidate) => candidate.textContent === name || candidate.getAttribute('aria-label') === name)!;
const keydown = (target: Element, init: KeyboardEventInit) => act(() => { target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })); });
const escape = (target: Element, init: KeyboardEventInit = {}) => keydown(target, { key: 'Escape', ...init });

/** The dialog of a state that the test holds, opened by the page's own button. */
const Opener = ({ dialog }: { dialog: (close: () => void) => ReactNode }) => {
    const [open, setOpen] = useState(false);
    return (
        <>
            <button type="button" data-testid="opener" onClick={() => setOpen(true)}>open it</button>
            {open && dialog(() => setOpen(false))}
        </>
    );
};

const attachment = async (dialog: (close: () => void) => ReactNode) => {
    await draw(<Opener dialog={dialog} />);
    const opener = document.querySelector<HTMLButtonElement>('[data-testid="opener"]')!;
    opener.focus();
    await act(async () => opener.click());
    return opener;
};

const CASES: Array<{ name: string; backdrop: boolean; opener: () => Promise<HTMLElement> }> = [
    { name: 'the instructions', backdrop: true, opener: () => attachment((close) => <ChatInstructionsDialog onClose={close} />) },
    { name: 'the camera', backdrop: true, opener: () => attachment((close) => <CameraCaptureDialog onClose={close} onCapture={() => undefined} onFailure={() => undefined} />) },
    { name: 'the score', backdrop: true, opener: () => attachment((close) => <ChatScoreDialog attachment={score} onClose={close} />) },
    {
        name: 'the enlarged simulation',
        backdrop: false,
        opener: async () => {
            await draw(<SimulationCard simulation={{ id: 'sim-1', title: 'Pendulum', size: 2048 }} />);
            await act(async () => buttonNamed('chat.simulation.run').click());
            const expand = buttonNamed('chat.simulation.expand');
            expand.focus();
            await act(async () => expand.click());
            return expand;
        },
    },
];

describe.each(CASES)('$name (a dialog of the chat)', ({ opener, backdrop }) => {
    it('is drawn on the chat\'s layer as a modal dialog, and keeps the page behind it out of reach', async () => {
        await opener();
        expect(dialogs()).toHaveLength(1);
        const [dialog] = dialogs();
        expect(dialog.closest('[data-ai-chat-layer]')).toBe(layer());
        expect(dialog.getAttribute('aria-modal')).toBe('true');
        expect(dialog.hasAttribute('data-chat-modal')).toBe(true);
        expect(page.hasAttribute('inert')).toBe(true);
        expect(page.getAttribute('data-chat-inert')).toBe('1');
        expect(layer().hasAttribute('inert')).toBe(false);
    });

    it('takes focus when it opens and gives it back when it closes', async () => {
        const from = await opener();
        const [dialog] = dialogs();
        expect(dialog.contains(document.activeElement)).toBe(true);
        await escape(dialog);
        expect(dialogs()).toHaveLength(0);
        expect(document.activeElement).toBe(from);
        expect(page.hasAttribute('inert')).toBe(false);
        expect(page.hasAttribute('data-chat-inert')).toBe(false);
    });

    it('has a backdrop that stays live beside it, and is told so', async () => {
        await opener();
        const [dialog] = dialogs();
        const marked = dialog.closest('[data-chat-backdrop]') ?? layer().querySelector('[data-chat-backdrop]');
        expect(marked, 'the backdrop is not marked data-chat-backdrop').not.toBeNull();
        expect(marked!.hasAttribute('inert')).toBe(false);
        if (backdrop) {
            await act(async () => (marked as HTMLElement).click());
            expect(dialogs()).toHaveLength(0);
        }
    });

    it('is not closed by a click inside it (the backdrop around it hears only its own)', async () => {
        await opener();
        const [dialog] = dialogs();
        await act(async () => dialog.click());
        await act(async () => dialog.querySelector<HTMLElement>('h3')?.click());
        expect(dialogs()).toHaveLength(1);
    });

    it('closes on Escape from the dialog and from a control inside it', async () => {
        await opener();
        const inside = dialogs()[0].querySelector<HTMLElement>('button')!;
        await escape(inside);
        expect(dialogs()).toHaveLength(0);
    });

    it('does not close on the Escape that ends an input method\'s composition, or on one that is held down', async () => {
        await opener();
        const [dialog] = dialogs();
        await escape(dialog, { isComposing: true });
        await escape(dialog, { keyCode: 229 });
        await escape(dialog, { repeat: true });
        expect(dialogs()).toHaveLength(1);
        await escape(dialog);
        expect(dialogs()).toHaveLength(0);
    });

    it('lets no key it is typed go up to the app\'s own handler above the chat (the page\'s `document` and `window` are modalLayer.test.tsx and the browser)', async () => {
        await opener();
        const inside = dialogs()[0].querySelector<HTMLElement>('button')!;
        await keydown(inside, { key: 'x' });
        await keydown(inside, { key: 'Tab' });
        await escape(dialogs()[0]);
        expect(heardAbove).toEqual([]);
    });

    it('is made of nothing a host\'s stylesheet could meet: the names it wears are the module\'s, hashed', async () => {
        await opener();
        const GLOBAL = /^(?:ui-|modal-|glass|animate-|gradient-text|status-pane|confirm-dialog-|file-context-|chat-(?:send|model|mode|composer|session|message|frame|subagent))/;
        const names = new Set<string>();
        for (const element of [dialogs()[0], ...dialogs()[0].querySelectorAll('*'), ...(dialogs()[0].closest('[data-chat-backdrop]') ? [dialogs()[0].closest('[data-chat-backdrop]')!] : [])]) {
            for (const name of element.classList) names.add(name);
        }
        expect([...names].filter((name) => GLOBAL.test(name))).toEqual([]);
        expect(names.size).toBeGreaterThan(0);
        for (const name of names) expect(name, `${name} is not a module's name`).toMatch(MODULE_NAME);
    });
});

describe('the score dialog while it reads', () => {
    it('says it is loading, with a spinner that turns (the chat\'s `spin`, not a name of the kit\'s)', async () => {
        const waiting = fakeChatTransport({ readUrl: () => new Promise<ArrayBuffer>(() => undefined) });
        const reading = { ...score, size: 10, previewUrl: '/api/app/chat/attachments/a1' } as ChatAttachment;
        await act(async () => root.render(
            <WithChatHost host={fakeChatHost()} transport={waiting}><Chat><ChatScoreDialog attachment={reading} onClose={() => undefined} /></Chat></WithChatHost>,
        ));
        const [dialog] = dialogs();
        expect(dialog.textContent).toContain('chat.score.loading');
        const spinner = dialog.querySelector('svg.lucide-loader-circle, svg.lucide-loader-2, svg[class*="spin"]');
        expect(spinner?.getAttribute('class')).toMatch(/chat-ctl-spin/);
    });
});

describe('a dialog over a dialog', () => {
    it('closes only the one on top, and leaves the page out of reach until the last is shut', async () => {
        await draw(
            <>
                <Opener dialog={(close) => <ChatInstructionsDialog onClose={close} />} />
                <Opener dialog={(close) => <CameraCaptureDialog onClose={close} onCapture={() => undefined} onFailure={() => undefined} />} />
            </>,
        );
        const openers = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="opener"]')];
        await act(async () => openers[0].click());
        expect(dialogs()).toHaveLength(1);
        expect(page.hasAttribute('inert')).toBe(true);
        // The second opener is in the page, behind the first dialog (jsdom has no hit testing: the script presses it).
        await act(async () => openers[1].click());
        expect(dialogs()).toHaveLength(2);
        const [below, top] = dialogs();
        expect(Number(top.getAttribute('data-chat-modal'))).toBeGreaterThan(Number(below.getAttribute('data-chat-modal')));
        // The one below, and its backdrop with it, is behind the one on top.
        expect(below.closest('[data-chat-backdrop]')!.hasAttribute('inert')).toBe(true);
        await escape(top);
        expect(dialogs()).toEqual([below]);
        expect(below.closest('[data-chat-backdrop]')!.hasAttribute('inert')).toBe(false);
        expect(page.hasAttribute('inert')).toBe(true);
        await escape(below);
        expect(dialogs()).toHaveLength(0);
        expect(page.hasAttribute('inert')).toBe(false);
    });
});

describe('the list of conversations as a drawer', () => {
    const List = ({ open, column = false, onClose = () => undefined, onDelete = () => undefined }: { open: boolean; column?: boolean; onClose?: () => void; onDelete?: (id: string) => void }) => (
        <ChatSessionList
            sessions={sessions}
            activeId="s1"
            open={open}
            alwaysDrawer={!column}
            onClose={onClose}
            onSelect={() => undefined}
            onNew={() => undefined}
            onRename={() => undefined}
            onTogglePin={() => undefined}
            onDelete={onDelete}
        />
    );
    const drawer = () => document.querySelector<HTMLElement>('aside')!;
    const scrim = () => document.querySelector<HTMLElement>('[data-chat-backdrop]');

    it('is inert while closed, and a modal dialog while open, in the page\'s tree (not on the layer)', async () => {
        await draw(<List open={false} />);
        expect(drawer().hasAttribute('inert')).toBe(true);
        expect(drawer().getAttribute('role')).toBeNull();
        await draw(<List open />);
        expect(drawer().hasAttribute('inert')).toBe(false);
        expect(drawer().getAttribute('role')).toBe('dialog');
        expect(drawer().getAttribute('aria-modal')).toBe('true');
        expect(drawer().hasAttribute('data-chat-modal')).toBe(true);
        // It holds the keyboard, as the dialogs do: the host's capture listener is to leave its keys alone (README).
        expect(drawer().hasAttribute('data-chat-keys')).toBe(true);
        expect(drawer().closest('[data-ai-chat-layer]')).toBeNull();
        // What is behind it, up to <body>, is inert: the page's button, not the drawer and not its scrim.
        expect(trigger.closest('[inert]')).not.toBeNull();
        expect(page.hasAttribute('inert')).toBe(false);
        expect(trigger.hasAttribute('inert')).toBe(true);
        expect(scrim()).not.toBeNull();
        expect(scrim()!.hasAttribute('inert')).toBe(false);
    });

    it('closes on Escape, on a click on its scrim, and gives focus back to what had it', async () => {
        const onClose = vi.fn();
        await draw(<List open onClose={onClose} />);
        expect(drawer().contains(document.activeElement)).toBe(true);
        await escape(drawer());
        expect(onClose).toHaveBeenCalledTimes(1);
        await act(async () => scrim()!.click());
        expect(onClose).toHaveBeenCalledTimes(2);
        // Shut, it gives focus back to the page's button. (What stays in jsdom is the drawer: React puts focus back on the
        // element that had it before a commit, and only a browser's `inert`, which the shut drawer has, refuses it. The
        // browser is examples/modalLayerCheck.mjs.)
        const focused = vi.spyOn(trigger, 'focus');
        await draw(<List open={false} onClose={onClose} />);
        expect(focused).toHaveBeenCalledTimes(1);
        expect(trigger.hasAttribute('inert')).toBe(false);
        expect(drawer().hasAttribute('inert')).toBe(true);
    });

    it('has the search\'s own Escape clear the search first, and the drawer\'s the next', async () => {
        const onClose = vi.fn();
        await draw(<List open onClose={onClose} />);
        const search = document.querySelector<HTMLInputElement>('input[type="search"]')!;
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        await act(async () => { set.call(search, 'abc'); search.dispatchEvent(new Event('input', { bubbles: true })); });
        await escape(search);
        expect(search.value).toBe('');
        expect(onClose).not.toHaveBeenCalled();
        await escape(search);
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('leaves the Escape of an input method\'s composition to the composition, in the search and in the rename field', async () => {
        const onClose = vi.fn();
        await draw(<List open onClose={onClose} />);
        const search = document.querySelector<HTMLInputElement>('input[type="search"]')!;
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        await act(async () => { set.call(search, 'abc'); search.dispatchEvent(new Event('input', { bubbles: true })); });
        await escape(search, { isComposing: true });
        await escape(search, { keyCode: 229 });
        expect(search.value).toBe('abc');
        expect(onClose).not.toHaveBeenCalled();
        await escape(search);
        expect(search.value).toBe('');
        await act(async () => buttonNamed('chat.sessions.rename').click());
        const field = document.querySelector<HTMLInputElement>('form input')!;
        await escape(field, { isComposing: true });
        await escape(field, { keyCode: 229 });
        expect(document.querySelector('form input')).not.toBeNull();
        expect(onClose).not.toHaveBeenCalled();
        await escape(field);
        expect(document.querySelector('form input')).toBeNull();
    });

    it('holds no key while it is a column of the page: what is typed in it goes on up to the app', async () => {
        await draw(<List open={false} column />);
        expect(drawer().getAttribute('role')).toBeNull();
        expect(drawer().hasAttribute('inert')).toBe(false);
        expect(drawer().hasAttribute('data-chat-keys')).toBe(false);
        const search = document.querySelector<HTMLInputElement>('input[type="search"]')!;
        await keydown(search, { key: 'x' });
        await escape(search);
        expect(heardAbove).toEqual(['x', 'Escape']);
    });

    it('has the rename field\'s own Escape take back the rename alone', async () => {
        const onClose = vi.fn();
        await draw(<List open onClose={onClose} />);
        await act(async () => buttonNamed('chat.sessions.rename').click());
        const field = document.querySelector<HTMLInputElement>('form input')!;
        expect(field).not.toBeNull();
        await escape(field);
        expect(document.querySelector('form input')).toBeNull();
        expect(onClose).not.toHaveBeenCalled();
        await escape(drawer());
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('opens the instructions over the drawer, and Escape closes the instructions, then the drawer', async () => {
        const onClose = vi.fn();
        await draw(<List open onClose={onClose} />);
        await act(async () => buttonNamed('chat.instructions.open').click());
        expect(dialogs()).toHaveLength(2);
        const [, instructions] = dialogs();
        expect(instructions.closest('[data-ai-chat-layer]')).toBe(layer());
        // The drawer is behind the dialog on top (in the page, which is out of reach as a whole).
        expect(drawer().closest('[inert]')).not.toBeNull();
        await escape(instructions);
        expect(dialogs()).toHaveLength(1);
        expect(onClose).not.toHaveBeenCalled();
        expect(drawer().closest('[inert]')).toBeNull();
        await escape(drawer());
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('asks before a conversation is deleted, on the layer; its Escape and its backdrop shut the question only', async () => {
        const onDelete = vi.fn();
        const onClose = vi.fn();
        await draw(<List open onDelete={onDelete} onClose={onClose} />);
        await act(async () => buttonNamed('chat.sessions.delete').click());
        const confirm = document.querySelector<HTMLElement>('[role="alertdialog"]')!;
        expect(confirm.closest('[data-ai-chat-layer]')).toBe(layer());
        expect(drawer().closest('[inert]')).not.toBeNull();
        // What goes with it is said before it goes (feature-gaps-2026-12-28.md).
        expect(confirm.textContent).toContain('chat.sessions.deleteFiles');
        await escape(confirm);
        expect(document.querySelector('[role="alertdialog"]')).toBeNull();
        expect(onDelete).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();
        expect(drawer().closest('[inert]')).toBeNull();
        // Confirmed, it deletes: the words are the chat's own (`chat.ui.common`), not the kit's.
        await act(async () => buttonNamed('chat.sessions.delete').click());
        const labels = [...document.querySelectorAll<HTMLElement>('[role="alertdialog"] button')].map((button) => button.textContent);
        expect(labels).toEqual(['chat.ui.common.cancel', 'chat.ui.common.delete']);
        await act(async () => buttonNamed('chat.ui.common.delete').click());
        expect(onDelete).toHaveBeenCalledWith('s1');
    });

    it('draws no name a host\'s stylesheet could meet', async () => {
        await draw(<List open />);
        const GLOBAL = /^(?:ui-|modal-|glass|animate-|gradient-text|chat-(?:send|model|mode|composer|session|message|frame|subagent))/;
        const names = new Set<string>();
        for (const element of [drawer(), ...drawer().querySelectorAll('*'), scrim()!]) for (const name of element.classList) names.add(name);
        expect([...names].filter((name) => GLOBAL.test(name))).toEqual([]);
        for (const name of names) expect(name, `${name} is not a module's name`).toMatch(MODULE_NAME);
    });
});
