// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useFrameLoop } from '../useFrameLoop';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let queue: { id: number; callback: FrameRequestCallback }[];
let nextId: number;
let clock: number;
let host: HTMLDivElement;
let root: Root;

const frames = (count: number, stepMs = 16) => {
    for (let i = 0; i < count; i++) {
        clock += stepMs;
        const due = queue;
        queue = [];
        act(() => {
            for (const frame of due) frame.callback(clock);
        });
    }
};

beforeEach(() => {
    queue = [];
    nextId = 0;
    clock = 1000;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
        queue.push({ id: ++nextId, callback });
        return nextId;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
        queue = queue.filter((frame) => frame.id !== id);
    });
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    host = document.createElement('div');
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

interface ProbeProps {
    tick: (now: number, dt: number) => boolean | void;
    reduced?: boolean;
    wake?: unknown;
}
const Probe = ({ tick, reduced = false, wake }: ProbeProps) => {
    useFrameLoop(tick, reduced, wake);
    return null;
};
const render = (props: ProbeProps) => act(() => root.render(<Probe {...props} />));

describe('useFrameLoop', () => {
    it('ticks at every frame, with the seconds since the last one', () => {
        const tick = vi.fn();
        render({ tick });
        frames(3, 16);
        expect(tick).toHaveBeenCalledTimes(3);
        expect(tick.mock.calls.map((call) => call[1])).toEqual([0.016, 0.016, 0.016]);
    });

    it('does not let a long gap (a hidden tab) become a long step: a quarter of a second at most', () => {
        const tick = vi.fn();
        render({ tick });
        frames(1, 16);
        frames(1, 60000);
        expect(tick.mock.calls[1][1]).toBe(0.25);
    });

    it('ticks a few times a second when less motion is asked for, and keeps asking for frames', () => {
        const tick = vi.fn();
        render({ tick, reduced: true });
        frames(40, 16); // 640 ms
        expect(tick.mock.calls.length).toBeGreaterThanOrEqual(2);
        expect(tick.mock.calls.length).toBeLessThanOrEqual(3);
        expect(queue).toHaveLength(1);
    });

    it('asks for no more frames after a tick that says false, and none are left queued', () => {
        const tick = vi.fn(() => false);
        render({ tick });
        frames(1);
        expect(tick).toHaveBeenCalledTimes(1);
        expect(queue).toHaveLength(0);
        frames(5);
        expect(tick).toHaveBeenCalledTimes(1);
    });

    it('goes on after a tick that says true or nothing', () => {
        const tick = vi.fn(() => true);
        render({ tick });
        frames(3);
        expect(tick).toHaveBeenCalledTimes(3);
        expect(queue).toHaveLength(1);
    });

    it('starts again when what wakes it changes, and only then', () => {
        const tick = vi.fn(() => false);
        render({ tick, wake: 'a' });
        frames(2);
        expect(tick).toHaveBeenCalledTimes(1);
        render({ tick, wake: 'a' });
        frames(2);
        expect(tick).toHaveBeenCalledTimes(1);
        render({ tick, wake: 'b' });
        frames(2);
        expect(tick).toHaveBeenCalledTimes(2);
    });

    it('reads the newest tick: a screen that changed is drawn by its newest closure', () => {
        const first = vi.fn();
        const second = vi.fn();
        render({ tick: first });
        frames(1);
        render({ tick: second });
        frames(1);
        expect(first).toHaveBeenCalledTimes(1);
        expect(second).toHaveBeenCalledTimes(1);
    });

    it('leaves no frame asked for when the screen goes', () => {
        render({ tick: vi.fn() });
        expect(queue).toHaveLength(1);
        act(() => root.unmount());
        expect(queue).toHaveLength(0);
        root = createRoot(host);
    });

    it('asks for frames afresh when less motion is turned on or off, and leaves one only', () => {
        render({ tick: vi.fn(), reduced: false });
        render({ tick: vi.fn(), reduced: true });
        expect(queue).toHaveLength(1);
        render({ tick: vi.fn(), reduced: false });
        expect(queue).toHaveLength(1);
    });
});
