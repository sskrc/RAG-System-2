// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useVisiblePolling } from '../useVisiblePolling';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let visibility: DocumentVisibilityState = 'visible';
const show = (state: DocumentVisibilityState) => {
    visibility = state;
    document.dispatchEvent(new Event('visibilitychange'));
};
const start = (read: (current: () => boolean) => Promise<void>, source?: unknown) => {
    const Probe = () => {
        useVisiblePolling(read, 1000, source);
        return null;
    };
    act(() => root.render(<Probe />));
};
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
    vi.useFakeTimers();
    visibility = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
    root = createRoot(document.createElement('div'));
});

afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
});

describe('useVisiblePolling', () => {
    it('asks for nothing while hidden and once when shown again', async () => {
        const read = vi.fn(async () => {});
        start(read);
        await pass(2000);
        expect(read).toHaveBeenCalledTimes(3);
        show('hidden');
        await pass(10_000);
        expect(read).toHaveBeenCalledTimes(3);
        show('visible');
        await pass(0);
        expect(read).toHaveBeenCalledTimes(4);
    });

    it('does not read again for a short look away', async () => {
        const read = vi.fn(async () => {});
        start(read);
        await pass(100);
        show('hidden');
        await pass(100);
        show('visible');
        await pass(0);
        expect(read).toHaveBeenCalledTimes(1);
    });

    it('does not start a second read over a slow one', async () => {
        let finish = () => {};
        const read = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
        start(read);
        await pass(5000);
        expect(read).toHaveBeenCalledTimes(1);
        finish();
        await pass(1000);
        expect(read).toHaveBeenCalledTimes(2);
    });

    it('reads another source at once, and tells the late answer of the first', async () => {
        const Probe = ({ read, source }: { read: (current: () => boolean) => Promise<void>; source: string }) => {
            useVisiblePolling(read, 1000, source);
            return null;
        };
        const kept: string[] = [];
        let finishFirst = () => {};
        const first = async (current: () => boolean) => {
            await new Promise<void>((resolve) => { finishFirst = resolve; });
            if (current()) kept.push('first');
        };
        const second = async (current: () => boolean) => {
            if (current()) kept.push('second');
        };
        act(() => root.render(<Probe read={first} source="a" />));
        act(() => root.render(<Probe read={second} source="b" />));
        expect(kept).toEqual(['second']);
        finishFirst();
        await pass(0);
        expect(kept).toEqual(['second']);
    });
});
