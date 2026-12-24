// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
vi.mock('../../../lib/api', async (original) => ({ ...(await original<object>()), apiFetch: (...args: unknown[]) => apiFetch(...args) }));

import { useNetworkSpeed } from '../useNetworkSpeed';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let seen: ReturnType<typeof useNetworkSpeed>;
const Probe = ({ report }: { report: (value: ReturnType<typeof useNetworkSpeed>) => void }) => {
    report(useNetworkSpeed());
    return null;
};
/** An answer whose headers come at once and whose body never does, until it is aborted. */
const stuck = (_url: string, init: RequestInit) =>
    Promise.resolve({ ok: true, arrayBuffer: () => new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(new Error('aborted')))) });

beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    apiFetch.mockReset();
    root = createRoot(document.createElement('div'));
});
afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
});

describe('the speed measurement', () => {
    it('ends when the body stops, and can be made again', async () => {
        apiFetch.mockImplementationOnce(stuck);
        await act(async () => root.render(<Probe report={(value) => { seen = value; }} />));
        await act(() => vi.advanceTimersByTimeAsync(5000));
        expect(seen.measured).toBe(false);
        expect(vi.getTimerCount()).toBe(0);

        apiFetch.mockResolvedValueOnce({
            ok: true,
            arrayBuffer: async () => {
                await vi.advanceTimersByTimeAsync(100);
                return new ArrayBuffer(100_000);
            },
        });
        await act(() => seen.measure());
        expect(seen.measured).toBe(true);
        expect(seen.speedMbps).toBeGreaterThan(0);
        expect(vi.getTimerCount()).toBe(0);
    });
});
