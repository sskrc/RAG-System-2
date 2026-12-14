// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useFsWatcher } from '../useFsWatcher';

// live-sync-photos-2026-12-15.md P1: when the server's stream fell behind and lost some events, it says so, and the
// open folder is read again.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class FakeSource {
    static made: FakeSource[] = [];
    onopen: (() => void) | null = null;
    onmessage: ((event: MessageEvent<string>) => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(readonly url: string) {
        FakeSource.made.push(this);
    }
    close() {}
}

let root: Root;

beforeEach(() => {
    FakeSource.made = [];
    vi.stubGlobal('EventSource', FakeSource);
    root = createRoot(document.createElement('div'));
});

afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
});

describe('useFsWatcher', () => {
    it('reads the folder again when the server says it fell behind', () => {
        const onEvent = vi.fn();
        const onResync = vi.fn();
        const Probe = () => {
            useFsWatcher(5, onEvent, true, onResync);
            return null;
        };
        act(() => root.render(<Probe />));
        const [source] = FakeSource.made;
        act(() => source.onopen?.());
        act(() => source.onmessage?.({ data: '{"type":"resync"}' } as MessageEvent<string>));
        expect(onResync).toHaveBeenCalledTimes(1);
        expect(onEvent).not.toHaveBeenCalled();
    });
});
