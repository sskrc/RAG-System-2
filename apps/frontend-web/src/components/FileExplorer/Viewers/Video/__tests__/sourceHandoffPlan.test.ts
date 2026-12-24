import { describe, expect, it } from 'vitest';
import { FIRST_LEAD_SECONDS, planHandoff, type HandoffView } from '../sourceHandoffPlan';

type Change = { preview?: Partial<HandoffView['preview']>; original?: Partial<HandoffView['original']> } & Partial<Omit<HandoffView, 'preview' | 'original'>>;

/** A preview playing at 10 s and an original sent to 10.6 s, loaded. */
const view = ({ preview, original, ...rest }: Change = {}): HandoffView => ({
    preview: { time: 10, rate: 1, still: false, seeking: false, ...preview },
    original: { time: 10.6, duration: 60, paused: true, seeking: false, readyState: 4, buffered: 10, ...original },
    aimed: 10.6,
    lead: FIRST_LEAD_SECONDS,
    settled: 0,
    overdue: false,
    ...rest,
});

describe('planHandoff', () => {
    it('sends the original ahead of a playing preview, farther at a higher rate', () => {
        expect(planHandoff(view({ aimed: null, original: { time: 0 } }))).toEqual({ kind: 'aim', to: 10.6, lead: 0.6 });
        expect(planHandoff(view({ aimed: null, original: { time: 0 }, preview: { rate: 2 } }))).toEqual({ kind: 'aim', to: 11.2, lead: 0.6 });
        expect(planHandoff(view({ aimed: null, original: { readyState: 0, duration: NaN } }))).toEqual({ kind: 'wait' });
    });

    it('waits there for the preview, and starts when it arrives', () => {
        expect(planHandoff(view())).toEqual({ kind: 'wait' });
        expect(planHandoff(view({ preview: { time: 10.61 } }))).toEqual({ kind: 'play' });
    });

    it('does not start on what would stall at once', () => {
        const arrived = { time: 10.61 };
        expect(planHandoff(view({ preview: arrived, original: { readyState: 3, buffered: 0.4 } }))).toEqual({ kind: 'wait' });
        expect(planHandoff(view({ preview: arrived, original: { readyState: 3, buffered: 3 } }))).toEqual({ kind: 'play' });
    });

    it('goes farther ahead when the preview went past, once the seek has landed', () => {
        expect(planHandoff(view({ preview: { time: 12 }, original: { seeking: true, readyState: 1 } }))).toEqual({ kind: 'wait' });
        expect(planHandoff(view({ preview: { time: 12 }, original: { readyState: 2 } }))).toEqual({ kind: 'aim', to: 13.2, lead: 1.2 });
    });

    it('closes a small gap by the hidden speed, and swaps only after several looks together', () => {
        const playing = { paused: false };
        const behind = planHandoff(view({ original: { ...playing, time: 9.9 } }));
        expect(behind).toMatchObject({ kind: 'rate', together: false });
        expect(behind.kind === 'rate' && behind.rate).toBeGreaterThan(1);
        const together = { ...playing, time: 10.01 };
        const level = planHandoff(view({ original: together }));
        expect(level).toMatchObject({ kind: 'rate', together: true });
        // Still trimmed towards no gap at all.
        expect(level.kind === 'rate' && level.rate).toBeCloseTo(0.96);
        expect(planHandoff(view({ original: together, settled: 3 }))).toEqual({ kind: 'swap' });
        expect(planHandoff(view({ original: { ...together, readyState: 2 }, settled: 3 }))).toMatchObject({ kind: 'rate', together: false });
    });

    it('follows the viewer: a seek back, and a pause', () => {
        expect(planHandoff(view({ preview: { time: 2 } }))).toEqual({ kind: 'aim', to: 2.6, lead: 0.6 });
        expect(planHandoff(view({ preview: { seeking: true, time: 2 } }))).toEqual({ kind: 'wait' });
        const still = { still: true };
        expect(planHandoff(view({ preview: still, original: { paused: false } }))).toEqual({ kind: 'pause' });
        expect(planHandoff(view({ preview: still }))).toEqual({ kind: 'aim', to: 10, lead: 0.6 });
        expect(planHandoff(view({ preview: still, aimed: 10, original: { seeking: true } }))).toEqual({ kind: 'wait' });
        expect(planHandoff(view({ preview: still, aimed: 10, settled: 1 }))).toEqual({ kind: 'swap' });
    });

    it('settles at the end of an original that is a little shorter', () => {
        expect(planHandoff(view({ preview: { still: true, time: 60.02 } }))).toEqual({ kind: 'aim', to: 60, lead: 0.6 });
        expect(planHandoff(view({ preview: { still: true, time: 60.02 }, aimed: 60, settled: 1 }))).toEqual({ kind: 'swap' });
    });

    it('takes what there is when the connection cannot keep ahead', () => {
        const slow = { readyState: 3, buffered: 0.4 };
        expect(planHandoff(view({ overdue: true, original: slow }))).toEqual({ kind: 'play' });
        expect(planHandoff(view({ overdue: true, original: { ...slow, paused: false } }))).toEqual({ kind: 'swap' });
    });
});
