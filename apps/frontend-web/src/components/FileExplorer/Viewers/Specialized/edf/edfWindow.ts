/**
 * The visible window: decode the channels on screen for [t0, t0 + span),
 * run the display filters over a padded stretch, and cut the padding off.
 */

import { decodeWindow, type EdfFile, type EdfSignal, type Segment } from './edfParser';
import { applyChain, filterChain, filterPadding, type DisplayFilters } from './filters';

/** Drop the samples before `t` (the filter's settling padding). */
export function trimBefore(segs: Segment[], t: number): Segment[] {
    const out: Segment[] = [];
    for (const s of segs) {
        if (s.t0 >= t - 1e-12) { out.push(s); continue; }
        const i0 = Math.ceil((t - s.t0) * s.fs - 1e-9);
        if (i0 >= s.data.length) continue;
        out.push({ t0: s.t0 + i0 / s.fs, fs: s.fs, data: s.data.subarray(i0) });
    }
    return out;
}

export function decodeVisible(
    file: EdfFile, signals: EdfSignal[], t0: number, span: number, filters: DisplayFilters,
): Segment[][] {
    const pad = filterPadding(filters);
    return signals.map(sig => {
        const chain = filterChain(filters, sig.fs);
        if (!chain.length) return decodeWindow(file, sig, t0, t0 + span);
        const segs = decodeWindow(file, sig, t0 - pad, t0 + span);
        for (const s of segs) applyChain(s.data, chain);
        return trimBefore(segs, t0);
    });
}

/** Total samples a window would decode, for a cheap "too much" check. */
export function windowCost(signals: EdfSignal[], span: number): number {
    let n = 0;
    for (const s of signals) n += s.fs * span;
    return n;
}
