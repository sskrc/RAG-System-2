// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import useEventCallback from '../useEventCallback';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement | null = null;
afterEach(() => {
    host?.remove();
    host = null;
});

describe('useEventCallback', () => {
    it('keeps one identity and calls the closure of the latest render', () => {
        const seen: Array<(add: number) => number> = [];
        const Probe = ({ value }: { value: number }) => {
            seen.push(useEventCallback((add: number) => value + add));
            return null;
        };
        host = document.createElement('div');
        const root = createRoot(host);
        act(() => root.render(<Probe value={1} />));
        const first = seen[0];
        expect(first(5)).toBe(6);
        act(() => root.render(<Probe value={10} />));
        expect(seen.length).toBeGreaterThanOrEqual(2);
        expect(new Set(seen).size).toBe(1);
        // The identity the first render handed out now answers with the latest props.
        expect(first(5)).toBe(15);
        act(() => root.unmount());
    });
});
