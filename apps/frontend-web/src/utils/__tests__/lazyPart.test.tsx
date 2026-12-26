// @vitest-environment jsdom
import { act, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { lazyPart, usePart } from '../lazyPart';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The page after `Part` was drawn once, before anything else could run. */
const drawnAtOnce = (Part: React.ComponentType) => {
    const at = document.createElement('div');
    const waited = vi.fn(() => 'waiting');
    const Waiting = () => waited();
    act(() => createRoot(at).render(<Suspense fallback={<Waiting />}><Part /></Suspense>));
    return { at, waited };
};

describe('lazyPart', () => {
    it('draws code that is here without its fallback', async () => {
        const load = vi.fn(async () => ({ default: () => 'the part' }));
        const Part = lazyPart(load);
        await Part.prepare();
        const { at, waited } = drawnAtOnce(Part);
        expect(at.textContent).toBe('the part');
        expect(waited).not.toHaveBeenCalled();
        expect(load).toHaveBeenCalledTimes(1);
    });

    it('reads code that is not here when it is drawn', async () => {
        const Part = lazyPart(async () => ({ default: () => 'the part' }));
        const { at } = drawnAtOnce(Part);
        expect(at.textContent).toBe('waiting');
        await act(async () => { await Promise.resolve(); });
        await vi.waitFor(() => expect(at.textContent).toBe('the part'));
    });

    it('asks again for code that did not arrive ahead', async () => {
        const load = vi.fn<() => Promise<{ default: () => string }>>()
            .mockRejectedValueOnce(new Error('offline'))
            .mockResolvedValue({ default: () => 'the part' });
        const Part = lazyPart(load);
        await Part.prepare();
        expect(Part.isHere()).toBe(false);
        await Part.prepare();
        expect(Part.isHere()).toBe(true);
        expect(load).toHaveBeenCalledTimes(2);
    });
});

describe('usePart', () => {
    it('waits without a fallback of Suspense, then draws the part', async () => {
        const Part = lazyPart(async () => ({ default: () => 'the part' }));
        const suspended = vi.fn(() => 'suspended');
        const Fallback = () => suspended();
        const Page = () => (usePart(Part) ? <Suspense fallback={<Fallback />}><Part /></Suspense> : 'waiting');
        const at = document.createElement('div');
        act(() => createRoot(at).render(<Page />));
        expect(at.textContent).toBe('waiting');
        await act(async () => { await Part.prepare(); });
        expect(at.textContent).toBe('the part');
        expect(suspended).not.toHaveBeenCalled();
    });
});
