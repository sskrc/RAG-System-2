// Axis ticks and other "every step from lo to hi" loops over floats.
//
// `for (v = first; v <= hi; v += step)` stops advancing once `step` drops
// below half the float spacing at `v`: `v + step === v`, the condition stays
// true and the loop pushes (or draws) forever. An axis whose range is a few
// ulps wide (two frequencies 1 ulp apart, a VCD time past 1.1e15 ticks with a
// 0.1-tick minor step, Vensim values near 1e16) did exactly that and froze the
// tab (PA-206, PA-229, PA-235). Here every value is `first + i * step`,
// counted by index, the count is capped, and a step that cannot move the
// value gives one tick instead of a loop.

/** Upper bound on the values one call returns; an axis never needs more than a few hundred. */
export const MAX_TICKS = 1000;

const SLACK = 1e-9;

/**
 * Multiples of `step` in [lo, hi] (hi with a hair of relative slack, and
 * values within that hair of 0 written as 0), at most `maxTicks` of them.
 * Empty for a non-finite range or a step that is not a positive finite number.
 */
export function tickValues(lo: number, hi: number, step: number, maxTicks = MAX_TICKS): number[] {
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || !Number.isFinite(step) || !(step > 0) || hi < lo) return [];
    const first = Math.ceil(lo / step - SLACK) * step;
    if (!Number.isFinite(first)) return [];
    const snap = (v: number) => (Math.abs(v) < step * SLACK ? 0 : v);
    // The progress check: a step below the float spacing here would give
    // the same value again and again.
    if (first + step === first) return first <= hi + step * SLACK ? [snap(first)] : [];
    const count = Math.min(maxTicks, Math.floor((hi - first) / step + SLACK) + 1);
    const out: number[] = [];
    for (let i = 0; i < count; i++) out.push(snap(first + i * step));
    return out;
}

/**
 * `raw` rounded to 1, 2 or 5 x 10^k: `'up'` takes the smallest such step
 * that is at least `raw`, `'nearest'` the closest one. 0 when `raw` is not a
 * positive finite number (so `tickValues` returns nothing for it).
 */
export function niceStep(raw: number, rounding: 'up' | 'nearest' = 'up'): number {
    if (!Number.isFinite(raw) || !(raw > 0)) return 0;
    const mag = 10 ** Math.floor(Math.log10(raw));
    if (!(mag > 0)) return 0;
    const r = raw / mag;
    const m = rounding === 'up'
        ? (r > 5 ? 10 : r > 2 ? 5 : r > 1 ? 2 : 1)
        : (r < 1.5 ? 1 : r < 3 ? 2 : r < 7 ? 5 : 10);
    return m * mag;
}

/**
 * About `count` nice ticks over [lo, hi], and their step. A range that is
 * empty (hi <= lo) gives the one tick at `lo` and step 0.
 */
export function niceTicks(
    lo: number,
    hi: number,
    count: number,
    rounding: 'up' | 'nearest' = 'up',
): { ticks: number[]; step: number } {
    if (!(hi > lo)) return { ticks: Number.isFinite(lo) ? [lo] : [], step: 0 };
    const step = niceStep((hi - lo) / Math.max(1, count), rounding);
    return { ticks: tickValues(lo, hi, step), step };
}
