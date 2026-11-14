// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDevicePixelRatio } from '../useDevicePixelRatio';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Query {
    media: string;
    listeners: Set<() => void>;
}

let queries: Query[];
let host: HTMLDivElement;
let root: Root;
let seen: number[];

const setRatio = (value: number) => Object.defineProperty(window, 'devicePixelRatio', { value, configurable: true });
const Probe = () => {
    seen.push(useDevicePixelRatio());
    return null;
};

beforeEach(() => {
    queries = [];
    seen = [];
    setRatio(1);
    vi.stubGlobal('matchMedia', (media: string) => {
        const query: Query = { media, listeners: new Set() };
        queries.push(query);
        return {
            media,
            matches: true,
            addEventListener: (_type: string, listener: () => void) => query.listeners.add(listener),
            removeEventListener: (_type: string, listener: () => void) => query.listeners.delete(listener),
        };
    });
    host = document.createElement('div');
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
    setRatio(1);
});

describe('useDevicePixelRatio', () => {
    it('is the ratio now, and listens for the query of that ratio', () => {
        act(() => root.render(<Probe />));
        expect(seen[seen.length - 1]).toBe(1);
        expect(queries.map((query) => query.media)).toEqual(['(resolution: 1dppx)']);
        expect(queries[0].listeners.size).toBe(1);
    });

    it('is the new ratio when the query says it changed, and listens for the query of the new one (the old one is let go)', () => {
        act(() => root.render(<Probe />));
        setRatio(2);
        act(() => queries[0].listeners.forEach((listener) => listener()));
        expect(seen[seen.length - 1]).toBe(2);
        expect(queries.map((query) => query.media)).toEqual(['(resolution: 1dppx)', '(resolution: 2dppx)']);
        expect(queries[0].listeners.size).toBe(0);
        expect(queries[1].listeners.size).toBe(1);
        // and the next change is heard too
        setRatio(1.5);
        act(() => queries[1].listeners.forEach((listener) => listener()));
        expect(seen[seen.length - 1]).toBe(1.5);
    });

    it('lets go when the screen goes', () => {
        act(() => root.render(<Probe />));
        act(() => root.unmount());
        expect(queries.every((query) => query.listeners.size === 0)).toBe(true);
        root = createRoot(host);
    });

    it('is 1 where there is no media query to listen to', () => {
        vi.stubGlobal('matchMedia', undefined);
        setRatio(0);
        act(() => root.render(<Probe />));
        expect(seen[seen.length - 1]).toBe(1);
    });
});
