/**
 * Display filters for the trace view: second-order IIR sections from the
 * RBJ audio-EQ cookbook, run forward over the decoded window.
 *
 * They are for looking, not for analysis: a causal biquad shifts phase a
 * little, which is also what EDFbrowser's default display filters do. The
 * caller decodes some seconds before the window (`filterPadding`) so the
 * filter has settled by the time the visible part starts.
 */

export interface DisplayFilters {
    /** High-pass cut-off in Hz, 0 = off. */
    highpass: number;
    /** Low-pass cut-off in Hz, 0 = off. */
    lowpass: number;
    /** Notch centre in Hz (mains), 0 = off. */
    notch: number;
}

export const NO_FILTERS: DisplayFilters = { highpass: 0, lowpass: 0, notch: 0 };

export interface Biquad {
    b0: number; b1: number; b2: number; a1: number; a2: number;
}

type Kind = 'highpass' | 'lowpass' | 'notch';

export function designBiquad(kind: Kind, f0: number, fs: number, q = Math.SQRT1_2): Biquad | null {
    if (!(fs > 0) || !(f0 > 0) || f0 >= fs / 2 * 0.98) return null;
    const w0 = (2 * Math.PI * f0) / fs;
    const cos = Math.cos(w0), alpha = Math.sin(w0) / (2 * q);
    let b0: number, b1: number, b2: number;
    if (kind === 'lowpass') { b0 = (1 - cos) / 2; b1 = 1 - cos; b2 = (1 - cos) / 2; }
    else if (kind === 'highpass') { b0 = (1 + cos) / 2; b1 = -(1 + cos); b2 = (1 + cos) / 2; }
    else { b0 = 1; b1 = -2 * cos; b2 = 1; }
    const a0 = 1 + alpha;
    return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: (-2 * cos) / a0, a2: (1 - alpha) / a0 };
}

/** The sections a filter setting produces at a sample rate (inapplicable ones dropped). */
export function filterChain(f: DisplayFilters, fs: number): Biquad[] {
    const out: Biquad[] = [];
    const add = (b: Biquad | null) => { if (b) out.push(b); };
    if (f.highpass > 0) add(designBiquad('highpass', f.highpass, fs));
    if (f.lowpass > 0) add(designBiquad('lowpass', f.lowpass, fs));
    if (f.notch > 0) add(designBiquad('notch', f.notch, fs, 30));
    return out;
}

/** Filter in place (Direct Form I). The state starts at the first sample so a DC offset does not ring. */
export function applyChain(data: Float32Array, chain: Biquad[]): void {
    if (!chain.length || data.length === 0) return;
    for (const c of chain) {
        const x0 = data[0];
        // Steady state for a constant input x0: y = x0 * H(1).
        const dc = (c.b0 + c.b1 + c.b2) / (1 + c.a1 + c.a2);
        let x1 = x0, x2 = x0;
        let y1 = x0 * dc, y2 = x0 * dc;
        for (let i = 0; i < data.length; i++) {
            const x = data[i];
            const y = c.b0 * x + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
            x2 = x1; x1 = x;
            y2 = y1; y1 = y;
            data[i] = y;
        }
    }
}

/** Seconds to decode before the window so the filters have settled. */
export function filterPadding(f: DisplayFilters): number {
    let pad = 0;
    if (f.highpass > 0) pad = Math.max(pad, Math.min(10, 3 / f.highpass));
    if (f.lowpass > 0) pad = Math.max(pad, 0.2);
    if (f.notch > 0) pad = Math.max(pad, 1);
    return pad;
}

export const filtersActive = (f: DisplayFilters) => f.highpass > 0 || f.lowpass > 0 || f.notch > 0;
