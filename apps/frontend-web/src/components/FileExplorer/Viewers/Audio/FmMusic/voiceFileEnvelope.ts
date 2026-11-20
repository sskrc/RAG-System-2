/* The shape of an operator's envelope, as a schematic the screen draws beside the numbers (FmVoiceFileViewer.tsx).

   The chip's own envelope is a stepping of an attenuation counter by rates that depend on the note (the key scaling), so no one picture is the sound. This is a picture of the
   parameters: the attack from silence to the operator's level (its TL), the first decay (D1R) down to the sustain level (D1L), the second decay (D2R) while the key is held, and
   the release (RR) after it is let go. **A segment is wider the slower its rate is** (a rate of 0 does not move: a flat line); the heights are linear in the registers' steps and
   not in decibels. The widths are not times and the screen says so. Every number is inside 0..1 whatever the operator holds: a damaged voice draws. */

import type { VoiceOperator } from './voiceFileParse';

export interface EnvelopePoint {
    x: number;
    y: number;
}

export interface EnvelopeShape {
    points: EnvelopePoint[];
    /** Where the key is let go (x of the point the release starts at). */
    keyOff: number;
}

/** How wide a segment is for a rate of 0 to `max`: a fast one is thin, a rate of 0 is the widest. */
const widthOf = (rate: number, max: number): number => (rate <= 0 ? 1 : 0.04 + 0.96 * (1 - Math.min(rate, max) / max));
const FLAT_WIDTH = 0.2;

const clamp = (value: number, max: number): number => (Number.isFinite(value) ? Math.min(max, Math.max(0, value)) : 0);

export function envelopeShape(op: Pick<VoiceOperator, 'ar' | 'd1r' | 'd2r' | 'rr' | 'd1l' | 'tl'>): EnvelopeShape {
    const ar = clamp(op.ar, 31);
    const d1r = clamp(op.d1r, 31);
    const d2r = clamp(op.d2r, 31);
    const rr = clamp(op.rr, 15);
    const d1l = clamp(op.d1l, 15);
    const peak = (127 - clamp(op.tl, 127)) / 127;

    const raw: EnvelopePoint[] = [{ x: 0, y: 0 }];
    let x = 0;
    let level = 0;
    const to = (width: number, y: number) => {
        x += width;
        level = y;
        raw.push({ x, y });
    };
    // the attack: a rate of 0 never rises
    if (ar > 0) to(widthOf(ar, 31) * 0.6, peak);
    else to(FLAT_WIDTH, 0);
    // the first decay to the sustain level (the D1L steps are the register's: 15 is the lowest)
    const sustain = level * (1 - d1l / 15);
    if (d1r > 0 && sustain < level) to(widthOf(d1r, 31), sustain);
    else to(FLAT_WIDTH, level);
    // the second decay, while the key is held
    if (d2r > 0) to(widthOf(d2r, 31), 0);
    else to(FLAT_WIDTH, level);
    const keyOff = x;
    // the release: RR has four bits, and the chip doubles it and adds one
    to(widthOf(rr * 2 + 1, 31) * 0.6, 0);

    const total = x > 0 ? x : 1;
    return { points: raw.map((p) => ({ x: p.x / total, y: clamp(p.y, 1) })), keyOff: keyOff / total };
}
