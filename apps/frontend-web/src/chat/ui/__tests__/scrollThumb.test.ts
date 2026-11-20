import { describe, expect, it } from 'vitest';
import { INSET, MIN_THUMB, thumbMetrics } from '../scrollThumb';

// Where the scrollbar's thumb is, from the scroller's own numbers (scrollThumb.ts).

const size = (over: Partial<Parameters<typeof thumbMetrics>[0]> = {}) => ({ offsetHeight: 500, clientHeight: 500, scrollHeight: 2000, scrollTop: 0, ...over });

describe('thumbMetrics', () => {
    it('has no thumb for a scroller that fits its content, or has no height', () => {
        expect(thumbMetrics(size({ scrollHeight: 500 }))).toBeNull();
        expect(thumbMetrics(size({ scrollHeight: 500.4 }))).toBeNull();
        expect(thumbMetrics(size({ offsetHeight: 0, clientHeight: 0 }))).toBeNull();
    });

    it('is the share of the content that is shown, of the track, and starts at the inset', () => {
        const at = thumbMetrics(size())!;
        expect(at.trackHeight).toBe(500 - INSET * 2);
        expect(at.height).toBeCloseTo((500 / 2000) * (500 - INSET * 2));
        expect(at.top).toBe(INSET);
    });

    it('ends at the other inset when the content is scrolled to its end, and is in the middle for half', () => {
        const end = thumbMetrics(size({ scrollTop: 1500 }))!;
        expect(end.top + end.height).toBeCloseTo(500 - INSET);
        const half = thumbMetrics(size({ scrollTop: 750 }))!;
        expect(half.top).toBeCloseTo(INSET + (half.trackHeight - half.height) / 2);
    });

    it('is never shorter than the least a hand can aim at, and never leaves the track for an overscroll', () => {
        const long = thumbMetrics(size({ scrollHeight: 500_000 }))!;
        expect(long.height).toBe(MIN_THUMB);
        const over = thumbMetrics(size({ scrollTop: 99_999 }))!;
        expect(over.top + over.height).toBeCloseTo(500 - INSET);
        const under = thumbMetrics(size({ scrollTop: -40 }))!;
        expect(under.top).toBe(INSET);
    });

    it('measures the track on the border box (offsetHeight) and the share on the padding box (clientHeight)', () => {
        // A scroller with a 1px border: 502 tall, 500 inside.
        const at = thumbMetrics(size({ offsetHeight: 502, clientHeight: 500 }))!;
        expect(at.trackHeight).toBe(502 - INSET * 2);
        expect(at.height).toBeCloseTo((500 / 2000) * (502 - INSET * 2));
    });
});
