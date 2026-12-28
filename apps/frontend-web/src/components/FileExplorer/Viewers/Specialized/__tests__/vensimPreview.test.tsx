// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

// VensimPreview hosts SysDynLab's embedded editor (webvensim-integration-2026-10-28.md):
// it hands the file over when the editor is ready, takes the dirty state from
// it, saves the bytes it gives back, and hands over the file again when it was
// written elsewhere. The frame here is jsdom's empty one; the editor's side is
// played by dispatching its messages.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom lays nothing out: the bar's width is never measured.
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
};

const server = vi.hoisted(() => ({
    file: new TextEncoder().encode('{UTF-8}\nx = 1 ~ ~ |'),
    reads: 0,
    puts: [] as { url: string; body: ArrayBuffer }[],
}));
vi.mock('../../../../../lib/api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../../lib/api')>();
    return {
        ...actual,
        apiFetch: async (url: string, init?: RequestInit) => {
            if (init?.method === 'PUT') {
                server.puts.push({ url, body: init.body as ArrayBuffer });
                return new Response(null, { status: 204 });
            }
            server.reads += 1;
            return new Response(server.file.slice());
        },
    };
});

import VensimPreview from '../VensimPreview';

type Posted = { type: string; [key: string]: unknown };

let host: HTMLDivElement | null = null;
let root: Root | null = null;
afterEach(() => {
    if (root) act(() => root!.unmount());
    host?.remove();
    host = null;
    root = null;
    server.reads = 0;
    server.puts = [];
});

const settle = () => act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
});

async function mount(props: Partial<React.ComponentProps<typeof VensimPreview>> = {}) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    const element = (extra: Partial<React.ComponentProps<typeof VensimPreview>> = {}) => (
        <VensimPreview fileUuid="u1" filename="model.mdl" {...props} {...extra} />
    );
    await act(async () => root!.render(element()));
    const frame = host.querySelector('iframe')!;
    const posted: Posted[] = [];
    vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation((msg: unknown) => {
        posted.push(msg as Posted);
    });
    const say = (data: Record<string, unknown>) => act(async () => {
        window.dispatchEvent(new MessageEvent('message', { data, origin: window.location.origin, source: frame.contentWindow }));
    });
    const rerender = (extra: Partial<React.ComponentProps<typeof VensimPreview>>) => act(async () => root!.render(element(extra)));
    return { frame, posted, say, rerender };
}

describe('VensimPreview', () => {
    it('opens the file in the editor, saves what it gives back and follows writes made elsewhere', async () => {
        const dirty: boolean[] = [];
        let saveHandler: (() => Promise<boolean>) | null = null;
        const { frame, posted, say, rerender } = await mount({
            contentVersion: 3,
            onDirtyStateChange: (d) => dirty.push(d),
            registerSaveHandler: (handler) => {
                saveHandler = handler;
                return () => {};
            },
        });
        expect(frame.getAttribute('src')).toMatch(/^\/libs\/sysdynlab\/embed\.html\?theme=(dark|light)&lang=(en|ja)$/);

        await say({ type: 'sdl:ready', protocol: 'sdl-embed/1', version: 'v0' });
        await settle();
        const load = posted.find((m) => m.type === 'sdl:load')!;
        expect(load).toMatchObject({ name: 'model.mdl', readOnly: false });
        expect(new TextDecoder().decode(load.data as ArrayBuffer)).toContain('x = 1');

        await say({ type: 'sdl:loaded', warnings: [{ code: 'mdl.macro', message: 'macros are not supported', line: 3 }] });
        expect(host!.textContent).toContain('preview.vensim.warnings');
        await say({ type: 'sdl:changed', dirty: true });
        expect(dirty.at(-1)).toBe(true);

        // the overlay's save: the editor's bytes go to the file, then the editor is told
        let saved: Promise<boolean> | null = null;
        await act(async () => {
            saved = saveHandler!();
        });
        const request = posted.find((m) => m.type === 'sdl:save')!;
        const bytes = new TextEncoder().encode('{UTF-8}\nx = 2 ~ ~ |').buffer;
        await say({ type: 'sdl:save-data', requestId: request.requestId, data: bytes });
        await settle();
        expect(server.puts).toHaveLength(1);
        expect(server.puts[0].body).toBe(bytes);
        expect(posted.find((m) => m.type === 'sdl:saved')).toEqual({ type: 'sdl:saved', requestId: request.requestId });
        await say({ type: 'sdl:changed', dirty: false });
        await act(async () => {
            expect(await saved!).toBe(true);
        });
        expect(dirty.at(-1)).toBe(false);

        // written elsewhere: the new bytes go to the editor
        const reads = server.reads;
        await rerender({ contentVersion: 4 });
        await settle();
        expect(server.reads).toBe(reads + 1);
        expect(posted.filter((m) => m.type === 'sdl:external-change')).toHaveLength(1);
        // the same version again changes nothing
        await rerender({ contentVersion: 4 });
        await settle();
        expect(posted.filter((m) => m.type === 'sdl:external-change')).toHaveLength(1);
    });

    it('opens a share visitor\'s file read-only and offers no save', async () => {
        const { posted, say } = await mount({ readOnly: true, shareToken: 'tok' });
        await say({ type: 'sdl:ready', protocol: 'sdl-embed/1', version: 'v0' });
        await settle();
        expect(posted.find((m) => m.type === 'sdl:load')).toMatchObject({ readOnly: true });
        expect(host!.textContent).not.toContain('preview.vensim.save');
    });

    it('refuses an editor that speaks another protocol', async () => {
        const { posted, say } = await mount();
        await say({ type: 'sdl:ready', protocol: 'sdl-embed/2', version: 'v9' });
        await settle();
        expect(posted.find((m) => m.type === 'sdl:load')).toBeUndefined();
        expect(host!.textContent).toContain('preview.vensim.loadFailed');
    });

    it('ignores messages that do not come from its frame', async () => {
        const { posted } = await mount();
        await act(async () => {
            window.dispatchEvent(new MessageEvent('message', { data: { type: 'sdl:ready', protocol: 'sdl-embed/1' }, origin: window.location.origin, source: window }));
        });
        await settle();
        expect(posted).toEqual([]);
    });
});
