import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventBatch } from '../eventBatch';

// frontend-structure-followups-2026-10-15.md D2

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('EventBatch', () => {
    it('hands the events over once the stream has been quiet for the delay', () => {
        const batch = new EventBatch<number>(300);
        const flush = vi.fn();
        batch.add(1, flush);
        vi.advanceTimersByTime(200);
        batch.add(2, flush);
        vi.advanceTimersByTime(200);
        expect(flush).not.toHaveBeenCalled();
        vi.advanceTimersByTime(100);
        expect(flush).toHaveBeenCalledExactlyOnceWith([1, 2]);
    });

    it('gives the batch to the last flush it was handed, and starts over after', () => {
        const batch = new EventBatch<string>(300);
        const first = vi.fn();
        const second = vi.fn();
        batch.add('a', first);
        batch.add('b', second);
        vi.advanceTimersByTime(300);
        expect(first).not.toHaveBeenCalled();
        expect(second).toHaveBeenCalledExactlyOnceWith(['a', 'b']);
        batch.add('c', second);
        vi.advanceTimersByTime(300);
        expect(second).toHaveBeenLastCalledWith(['c']);
    });

    it('drops what is gathering when cancelled', () => {
        const batch = new EventBatch<number>(300);
        const flush = vi.fn();
        batch.add(1, flush);
        batch.cancel();
        vi.advanceTimersByTime(1000);
        expect(flush).not.toHaveBeenCalled();
    });
});
