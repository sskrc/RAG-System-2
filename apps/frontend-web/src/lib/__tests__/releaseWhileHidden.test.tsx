// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HIDDEN_RELEASE_MS, releaseWhileHidden } from '../releaseWhileHidden';
import { useReconnectingEventSource } from '../../hooks/useReconnectingEventSource';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let visibility: DocumentVisibilityState = 'visible';
const show = (state: DocumentVisibilityState) => {
    visibility = state;
    document.dispatchEvent(new Event('visibilitychange'));
};

/** Every stream opened, driven by the test. */
class FakeEventSource {
    static all: FakeEventSource[] = [];
    onopen: (() => void) | null = null;
    onmessage: ((event: MessageEvent<string>) => void) | null = null;
    onerror: (() => void) | null = null;
    closed = false;
    constructor(readonly url: string) {
        FakeEventSource.all.push(this);
    }
    close() {
        this.closed = true;
    }
}
const open = () => FakeEventSource.all.filter((source) => !source.closed);

beforeEach(() => {
    vi.useFakeTimers();
    visibility = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
    FakeEventSource.all = [];
    vi.stubGlobal('EventSource', FakeEventSource);
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.resetModules();
});

describe('releaseWhileHidden', () => {
    it('lets go after the page stays hidden, not for a short look away, and comes back when shown', () => {
        const release = vi.fn();
        const resume = vi.fn();
        const stop = releaseWhileHidden(release, resume);

        show('hidden');
        vi.advanceTimersByTime(HIDDEN_RELEASE_MS - 1);
        show('visible');
        vi.advanceTimersByTime(HIDDEN_RELEASE_MS * 2);
        expect(release).not.toHaveBeenCalled();
        expect(resume).not.toHaveBeenCalled();

        show('hidden');
        vi.advanceTimersByTime(HIDDEN_RELEASE_MS);
        expect(release).toHaveBeenCalledTimes(1);
        show('hidden');
        vi.advanceTimersByTime(HIDDEN_RELEASE_MS * 2);
        expect(release).toHaveBeenCalledTimes(1);
        show('visible');
        expect(resume).toHaveBeenCalledTimes(1);

        stop();
        show('hidden');
        vi.advanceTimersByTime(HIDDEN_RELEASE_MS * 2);
        expect(release).toHaveBeenCalledTimes(1);
    });

    it('lets go at once when the browser puts the page away, and comes back once when it is brought back', () => {
        const release = vi.fn();
        const resume = vi.fn();
        const stop = releaseWhileHidden(release, resume);

        window.dispatchEvent(new Event('pagehide'));
        expect(release).toHaveBeenCalledTimes(1);
        show('hidden');
        vi.advanceTimersByTime(HIDDEN_RELEASE_MS * 2);
        show('visible');
        expect(release).toHaveBeenCalledTimes(1);
        expect(resume).not.toHaveBeenCalled();
        window.dispatchEvent(new Event('pageshow'));
        expect(resume).toHaveBeenCalledTimes(1);

        // The first load's own `pageshow` is no return.
        window.dispatchEvent(new Event('pageshow'));
        expect(resume).toHaveBeenCalledTimes(1);
        stop();
        window.dispatchEvent(new Event('pagehide'));
        expect(release).toHaveBeenCalledTimes(1);
    });

    it('counts a page that starts hidden', () => {
        visibility = 'hidden';
        const release = vi.fn();
        releaseWhileHidden(release, () => undefined);
        vi.advanceTimersByTime(HIDDEN_RELEASE_MS);
        expect(release).toHaveBeenCalledTimes(1);
    });
});

describe('useReconnectingEventSource releaseWhenHidden', () => {
    let host: HTMLDivElement;
    let root: Root;
    const events: string[] = [];

    const Stream = ({ release }: { release: boolean }) => {
        useReconnectingEventSource({
            url: () => '/api/fs/events',
            releaseWhenHidden: release,
            onMessage: () => undefined,
            onOpen: () => events.push('open'),
            onDisconnect: () => events.push('drop'),
        });
        return null;
    };

    beforeEach(() => {
        events.length = 0;
        host = document.createElement('div');
        root = createRoot(host);
    });
    afterEach(() => {
        act(() => root.unmount());
    });

    it('closes a hidden page\'s stream as a drop and opens it again when shown', () => {
        act(() => root.render(<Stream release />));
        expect(open()).toHaveLength(1);
        act(() => open()[0].onopen?.());

        act(() => {
            show('hidden');
            vi.advanceTimersByTime(HIDDEN_RELEASE_MS);
        });
        expect(open()).toHaveLength(0);
        expect(events).toEqual(['open', 'drop']);
        // No retry while hidden.
        act(() => vi.advanceTimersByTime(60_000));
        expect(FakeEventSource.all).toHaveLength(1);

        act(() => show('visible'));
        expect(open()).toHaveLength(1);
        act(() => open()[0].onopen?.());
        expect(events).toEqual(['open', 'drop', 'open']);
    });

    it('keeps the stream of a caller that did not ask', () => {
        act(() => root.render(<Stream release={false} />));
        act(() => {
            show('hidden');
            vi.advanceTimersByTime(HIDDEN_RELEASE_MS * 3);
        });
        expect(open()).toHaveLength(1);
    });

    it.each([true, false])('closes the stream of a page put away and opens it when it is back (releaseWhenHidden %s)', (release) => {
        act(() => root.render(<Stream release={release} />));
        act(() => open()[0].onopen?.());
        act(() => window.dispatchEvent(new Event('pagehide')));
        expect(open()).toHaveLength(0);
        act(() => vi.advanceTimersByTime(60_000));
        expect(FakeEventSource.all).toHaveLength(1);
        act(() => window.dispatchEvent(new Event('pageshow')));
        expect(open()).toHaveLength(1);
        expect(events).toEqual(['open', 'drop']);
    });

    it('closes a stream still retrying when the page went hidden, and retries no more until shown', () => {
        act(() => root.render(<Stream release />));
        act(() => open()[0].onerror?.());
        act(() => {
            show('hidden');
            vi.advanceTimersByTime(HIDDEN_RELEASE_MS);
        });
        expect(open()).toHaveLength(0);
        const made = FakeEventSource.all.length;
        act(() => vi.advanceTimersByTime(120_000));
        expect(FakeEventSource.all).toHaveLength(made);
        act(() => show('visible'));
        expect(open()).toHaveLength(1);
    });
});

describe('watchUserNews while hidden', () => {
    it('lets the page\'s one connection go and, shown again, tells the listeners to read again', async () => {
        const { watchUserNews } = await import('../userNews');
        const onResync = vi.fn();
        const stop = watchUserNews({ onItem: () => undefined, onResync });
        expect(open()).toHaveLength(1);
        open()[0].onopen?.();

        show('hidden');
        vi.advanceTimersByTime(HIDDEN_RELEASE_MS);
        expect(open()).toHaveLength(0);
        // Another part of the page listening meanwhile opens nothing.
        const stopOther = watchUserNews({ onItem: () => undefined, onResync: () => undefined });
        vi.advanceTimersByTime(60_000);
        expect(FakeEventSource.all).toHaveLength(1);

        show('visible');
        expect(open()).toHaveLength(1);
        expect(onResync).not.toHaveBeenCalled();
        open()[0].onopen?.();
        expect(onResync).toHaveBeenCalledTimes(1);

        stopOther();
        stop();
        expect(open()).toHaveLength(0);
        // The last listener gone, hiding does nothing more.
        show('hidden');
        vi.advanceTimersByTime(HIDDEN_RELEASE_MS);
        show('visible');
        expect(FakeEventSource.all).toHaveLength(2);
    });
});
