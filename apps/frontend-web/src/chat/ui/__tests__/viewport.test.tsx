// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { COMPACT_QUERY, NARROW_QUERY, useIsCompact, useIsMobile } from '../viewport';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('useIsCompact / useIsMobile', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('answer false where there is no screen to ask (server rendering)', () => {
        const Probe = () => `${useIsCompact()}/${useIsMobile()}`;
        // The server snapshot is false whatever the window says.
        vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
        expect(renderToStaticMarkup(<Probe />)).toBe('false/false');
    });

    it('follow the media query as it changes, and let go of it on unmount', () => {
        const lists = new Map<string, { matches: boolean; listeners: Set<() => void> }>();
        vi.stubGlobal('matchMedia', (query: string) => {
            if (!lists.has(query)) lists.set(query, { matches: false, listeners: new Set() });
            const list = lists.get(query)!;
            return {
                get matches() { return list.matches; },
                addEventListener: (_type: string, listener: () => void) => list.listeners.add(listener),
                removeEventListener: (_type: string, listener: () => void) => list.listeners.delete(listener),
            };
        });
        const seen: string[] = [];
        const Probe = () => {
            seen.push(`${useIsCompact()}/${useIsMobile()}`);
            return null;
        };
        const host = document.createElement('div');
        const root = createRoot(host);
        act(() => root.render(<Probe />));
        expect(seen.at(-1)).toBe('false/false');
        // A short screen is compact and not narrow.
        act(() => { lists.get(COMPACT_QUERY)!.matches = true; lists.get(COMPACT_QUERY)!.listeners.forEach((listener) => listener()); });
        expect(seen.at(-1)).toBe('true/false');
        act(() => { lists.get(NARROW_QUERY)!.matches = true; lists.get(NARROW_QUERY)!.listeners.forEach((listener) => listener()); });
        expect(seen.at(-1)).toBe('true/true');
        act(() => root.unmount());
        expect([...lists.values()].every((list) => list.listeners.size === 0)).toBe(true);
    });
});
