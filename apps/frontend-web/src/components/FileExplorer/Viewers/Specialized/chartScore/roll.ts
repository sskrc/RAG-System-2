/** A piano roll: what the kern and MML parsers produce, and the canvas painting of it. */

import { STAGE } from '../../Common/viewerPalette';
import { MEASURE_LINE, NOTE_OUTLINE, ROLL_KEY_BLACK, VOICE_COLORS } from './palette';

export interface RollNote {
    /** Quarter notes from the start. */
    start: number;
    dur: number;
    /** MIDI note number. */
    pitch: number;
    voice: number;
}

export interface Roll {
    voices: string[];
    notes: RollNote[];
    /** Quarter notes where a bar starts (kern); empty when the format has none. */
    bars: number[];
    length: number;
}

export const MAX_ROLL_NOTES = 40_000;

const KEY_W = 30;
const HEAD = 18;
const ROW = 9;
const MAX_CANVAS = 15_000;
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const BLACK = new Set([1, 3, 6, 8, 10]);

function rollRange(roll: Roll): { low: number; high: number } {
    let low = 127;
    let high = 0;
    for (const n of roll.notes) {
        low = Math.min(low, n.pitch);
        high = Math.max(high, n.pitch);
    }
    return roll.notes.length ? { low: Math.max(0, low - 2), high: Math.min(127, high + 2) } : { low: 55, high: 79 };
}

/** The canvas size for a roll at `pixelsPerBeat` (the width is capped, so the scale may shrink). */
export function rollSize(roll: Roll, pixelsPerBeat: number): { width: number; height: number; scale: number } {
    const { low, high } = rollRange(roll);
    const scale = Math.min(pixelsPerBeat, MAX_CANVAS / Math.max(1, roll.length));
    return { width: Math.ceil(KEY_W + roll.length * scale) + 8, height: HEAD + (high - low + 1) * ROW, scale };
}

export function drawRoll(ctx: CanvasRenderingContext2D, roll: Roll, scale: number, width: number, height: number): void {
    const { low, high } = rollRange(roll);
    const y = (pitch: number) => HEAD + (high - pitch) * ROW;
    ctx.fillStyle = STAGE.ground;
    ctx.fillRect(0, 0, width, height);
    ctx.font = '10px sans-serif';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'right';
    for (let p = low; p <= high; p++) {
        if (BLACK.has(p % 12)) {
            ctx.fillStyle = ROLL_KEY_BLACK;
            ctx.fillRect(KEY_W, y(p), width - KEY_W, ROW);
        }
        if (p % 12 === 0) {
            ctx.fillStyle = STAGE.gridMajor;
            ctx.fillRect(KEY_W, y(p) + ROW - 1, width - KEY_W, 1);
            ctx.fillStyle = STAGE.ink;
            ctx.fillText(`${NAMES[0]}${Math.floor(p / 12) - 1}`, KEY_W - 4, y(p) + ROW / 2);
        }
    }
    // Beat lines every four quarter notes, bar lines where the file has them.
    ctx.fillStyle = STAGE.gridMinor;
    for (let b = 0; b <= roll.length; b += 4) ctx.fillRect(Math.round(KEY_W + b * scale), HEAD, 1, height - HEAD);
    ctx.fillStyle = MEASURE_LINE;
    ctx.textAlign = 'left';
    roll.bars.forEach((b, i) => {
        const x = Math.round(KEY_W + b * scale);
        ctx.fillRect(x, HEAD, 1, height - HEAD);
        if (i % 4 === 0) {
            ctx.fillStyle = STAGE.ink;
            ctx.fillText(String(i + 1), x + 3, HEAD / 2);
            ctx.fillStyle = MEASURE_LINE;
        }
    });
    for (const n of roll.notes) {
        ctx.fillStyle = VOICE_COLORS[n.voice % VOICE_COLORS.length];
        const x = KEY_W + n.start * scale;
        const w = Math.max(2, n.dur * scale - 1);
        ctx.fillRect(x, y(n.pitch) + 1, w, ROW - 2);
        ctx.strokeStyle = NOTE_OUTLINE;
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 0.5, y(n.pitch) + 1.5, Math.max(1, w - 1), ROW - 3);
    }
}
