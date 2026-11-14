/* Drawing the FM display: the channel rows (meter, keyboard, numbers) and the spectrum.

   Every function here takes a surface and numbers and draws; none reads the DOM, the player or the clock, so
   `fmDraw.test.ts` runs them on a recording surface. What is drawn is the canvas's part of a row; the buttons and
   the name of the row are the DOM's (FmChannelStage.tsx), so a screen reader and the keyboard have them as controls. */

import { drawDotText, GLYPH_ADVANCE, GLYPH_HEIGHT, textWidth, type DotSurface } from './dotFont';
import { FM_PALETTE, groupInk } from './palette';
import type { FmChannelFrame, FmChannelSpec } from './fmView';

/** The part of a canvas context the display draws with (a test supplies a recorder). */
export interface Surface extends DotSurface {
    clearRect(x: number, y: number, w: number, h: number): void;
}

export type ColumnId = 'note' | 'tone' | 'volume' | 'gate' | 'detune';

interface ColumnSpec {
    id: ColumnId;
    title: string;
    chars: number;
}

/** FMDSP's own columns, in its order: KN (key), TN (tone), VL (volume), GT (gate), DT (detune). */
const COLUMNS: readonly ColumnSpec[] = [
    { id: 'note', title: 'KN', chars: 4 },
    { id: 'tone', title: 'TN', chars: 3 },
    { id: 'volume', title: 'VL', chars: 3 },
    { id: 'gate', title: 'GT', chars: 3 },
    { id: 'detune', title: 'DT', chars: 4 },
];

/** What is dropped first when the canvas is too narrow for the lot: the last ones go first, the key stays. */
const DROP_ORDER: readonly ColumnId[] = ['detune', 'gate', 'volume', 'tone'];

export interface PlacedColumn {
    id: ColumnId;
    title: string;
    chars: number;
    x: number;
    width: number;
}

export interface StageLayout {
    width: number;
    height: number;
    rowH: number;
    headH: number;
    /** Pixels per dot of the dot font. */
    dot: number;
    pad: number;
    meter: { x: number; segs: number; segW: number; gap: number; width: number; height: number };
    keys: { x: number; width: number; octaveFrom: number; octaves: number; whiteW: number; whiteH: number; blackH: number };
    columns: PlacedColumn[];
}

interface Plan {
    segs: number;
    whiteW: number;
    columns: ColumnSpec[];
}

/** The dimensions of the display for a canvas `width` pixels wide holding `rows` rows. `narrow`: the phone's cut of it. */
export function computeStageLayout(width: number, rows: number, narrow: boolean): StageLayout {
    const dot = narrow ? 1 : 2;
    const rowH = narrow ? 20 : 26;
    const headH = GLYPH_HEIGHT * dot + 8;
    const pad = 6;
    const octaves = narrow ? 6 : 8;
    const octaveFrom = narrow ? 1 : 0;
    const segW = 3;
    const segGap = 1;
    const charW = GLYPH_ADVANCE * dot;
    const textW = (chars: number) => chars * charW - dot;
    // a character's width between the columns, so that two numbers side by side do not read as one
    const gap = charW;

    const plans: Plan[] = [];
    const fullSegs = narrow ? 10 : 24;
    for (const whiteW of narrow ? [3, 2] : [4, 3, 2]) {
        for (let dropped = 0; dropped <= DROP_ORDER.length; dropped++) {
            const gone = new Set(DROP_ORDER.slice(0, dropped));
            plans.push({ segs: fullSegs, whiteW, columns: COLUMNS.filter((column) => !gone.has(column.id)) });
        }
    }
    // the last resorts: a shorter meter and the thinnest keys, with the key alone
    plans.push({ segs: Math.max(6, Math.floor(fullSegs / 2)), whiteW: 2, columns: COLUMNS.slice(0, 1) });
    plans.push({ segs: 4, whiteW: 1, columns: COLUMNS.slice(0, 1) });

    const widthOf = (plan: Plan) => {
        const meterW = plan.segs * (segW + segGap) - segGap;
        const keysW = octaves * 7 * plan.whiteW;
        const cols = plan.columns.reduce((sum, column) => sum + textW(column.chars), 0) + gap * plan.columns.length;
        return pad * 2 + meterW + gap + keysW + cols;
    };
    const plan = plans.find((candidate) => widthOf(candidate) <= width) ?? plans[plans.length - 1];

    const meterW = plan.segs * (segW + segGap) - segGap;
    const keysX = pad + meterW + gap;
    const keysW = octaves * 7 * plan.whiteW;
    let x = keysX + keysW + gap;
    const columns: PlacedColumn[] = plan.columns.map((column) => {
        const w = textW(column.chars);
        const placed = { id: column.id, title: column.title, chars: column.chars, x, width: w };
        x += w + gap;
        return placed;
    });
    return {
        width,
        height: headH + rows * rowH,
        rowH,
        headH,
        dot,
        pad,
        meter: { x: pad, segs: plan.segs, segW, gap: segGap, width: meterW, height: Math.max(6, Math.floor(rowH / 3)) },
        keys: { x: keysX, width: keysW, octaveFrom, octaves, whiteW: plan.whiteW, whiteH: rowH - 8, blackH: Math.floor((rowH - 8) * 0.6) },
        columns,
    };
}

// ── keys

const WHITE_INDEX = [0, -1, 1, -1, 2, 3, -1, 4, -1, 5, -1, 6];
/** A black key sits on the line between two white keys: the index of the white key on its left. */
const BLACK_AFTER = [-1, 0, -1, 1, -1, -1, 3, -1, 4, -1, 5, -1];

export interface KeyShape {
    x: number;
    w: number;
    black: boolean;
}

/** Where the key for `note` (semitones from C0) is, in the keyboard that starts at `octaveFrom`. A note off either end is the key at that end. */
export function keyShape(note: number, keys: StageLayout['keys']): KeyShape {
    const lowest = keys.octaveFrom * 12;
    const highest = (keys.octaveFrom + keys.octaves) * 12 - 1;
    const clamped = Math.min(highest, Math.max(lowest, note));
    const octave = Math.floor(clamped / 12) - keys.octaveFrom;
    const semi = clamped % 12;
    const base = keys.x + octave * 7 * keys.whiteW;
    const white = WHITE_INDEX[semi];
    if (white >= 0) return { x: base + white * keys.whiteW, w: keys.whiteW, black: false };
    const blackW = Math.max(1, Math.floor(keys.whiteW * 0.6));
    return { x: base + (BLACK_AFTER[semi] + 1) * keys.whiteW - Math.floor(blackW / 2), w: blackW, black: true };
}

function drawKeyboard(ctx: Surface, layout: StageLayout, y: number, lit: number | null, onColor: string, offWhite: string, offBlack: string): void {
    const { keys } = layout;
    const top = y + Math.floor((layout.rowH - keys.whiteH) / 2);
    for (let octave = 0; octave < keys.octaves; octave++) {
        for (let white = 0; white < 7; white++) {
            ctx.fillStyle = offWhite;
            ctx.fillRect(keys.x + (octave * 7 + white) * keys.whiteW, top, Math.max(1, keys.whiteW - 1), keys.whiteH);
        }
    }
    const paintBlacks = (color: string, only: number | null) => {
        for (let octave = 0; octave < keys.octaves; octave++) {
            for (let semi = 0; semi < 12; semi++) {
                if (BLACK_AFTER[semi] < 0) continue;
                const note = (keys.octaveFrom + octave) * 12 + semi;
                if (only !== null && only !== note) continue;
                const shape = keyShape(note, keys);
                ctx.fillStyle = color;
                ctx.fillRect(shape.x, top, shape.w, keys.blackH);
            }
        }
    };
    paintBlacks(offBlack, null);
    if (lit !== null) {
        const shape = keyShape(lit, keys);
        const clamped = Math.min((keys.octaveFrom + keys.octaves) * 12 - 1, Math.max(keys.octaveFrom * 12, lit));
        if (shape.black) {
            paintBlacks(onColor, clamped);
        } else {
            ctx.fillStyle = onColor;
            ctx.fillRect(shape.x, top, Math.max(1, shape.w - 1), keys.whiteH);
            // the black keys beside it stay on top of it
            paintBlacks(offBlack, null);
        }
    }
}

// ── numbers

const pad3 = (n: number) => String(Math.max(0, Math.min(999, Math.round(n)))).padStart(3, '0');

/** A detune as FMDSP writes it: the size in three digits with the sign before it (none for 0). */
export function detuneText(detune: number): string {
    if (detune === 0) return ' 000';
    return `${detune < 0 ? '-' : '+'}${pad3(Math.abs(detune))}`;
}

/** What the column of `frame` says, in as many characters as the column has; empty for a column that has nothing for the channel. */
export function columnText(id: ColumnId, frame: FmChannelFrame): string {
    switch (id) {
        case 'note':
            return frame.noteText;
        case 'tone':
            return frame.tone === null ? '' : pad3(frame.tone);
        case 'volume':
            return frame.volume === null ? '' : pad3(frame.volume);
        case 'gate':
            return frame.gate === null ? '' : pad3(frame.gate);
        case 'detune':
            return frame.detune === null ? '' : detuneText(frame.detune);
    }
}

// ── rows

export interface RowDraw {
    spec: FmChannelSpec;
    /** Null before the first block of the song is there. */
    frame: FmChannelFrame | null;
    /** The meter's bar and the held peak (0 to 1): the tracker's, not the block's. */
    bar: number;
    peak: number;
    silenced: boolean;
    selected: boolean;
}

function drawMeter(ctx: Surface, layout: StageLayout, y: number, row: RowDraw): void {
    const { meter } = layout;
    const ink = groupInk(row.spec.group);
    const top = y + Math.floor((layout.rowH - meter.height) / 2);
    const lit = Math.round(row.bar * meter.segs);
    const peakSeg = Math.min(meter.segs - 1, Math.max(0, Math.round(row.peak * meter.segs) - 1));
    const clipFrom = Math.floor(meter.segs * 0.85);
    for (let seg = 0; seg < meter.segs; seg++) {
        let color = row.silenced ? FM_PALETTE.silencedOff : ink.off;
        if (seg < lit) color = row.silenced ? FM_PALETTE.silenced : seg >= clipFrom ? FM_PALETTE.clip : ink.on;
        else if (seg === peakSeg && row.peak > 0.02) color = row.silenced ? FM_PALETTE.silenced : ink.peak;
        ctx.fillStyle = color;
        ctx.fillRect(meter.x + seg * (meter.segW + meter.gap), top, meter.segW, meter.height);
    }
}

function drawRhythmCells(ctx: Surface, layout: StageLayout, y: number, row: RowDraw): void {
    const { keys } = layout;
    const drums = row.frame?.drums ?? [];
    const ink = groupInk('rhythm');
    const cells = 6;
    const gap = 3;
    const cellW = Math.floor((keys.width - gap * (cells - 1)) / cells);
    const height = keys.whiteH;
    const top = y + Math.floor((layout.rowH - height) / 2);
    for (let i = 0; i < cells; i++) {
        const drum = drums[i];
        const x = keys.x + i * (cellW + gap);
        let fill = row.silenced ? FM_PALETTE.silencedOff : ink.off;
        if (drum?.playing || (drum && drum.level > 0.02)) fill = row.silenced ? FM_PALETTE.silenced : ink.on;
        ctx.fillStyle = fill;
        ctx.fillRect(x, top, cellW, height);
        // the name of the sound, when the cell is wide enough to hold it
        const name = drum?.name ?? ['BD', 'SD', 'TOP', 'HH', 'TOM', 'RIM'][i];
        if (cellW >= textWidth(name) + 2) drawDotText(ctx, name, x + Math.floor((cellW - textWidth(name)) / 2), top + Math.floor((height - GLYPH_HEIGHT) / 2), 1, row.silenced ? FM_PALETTE.idle : FM_PALETTE.ground);
    }
}

/** Draws the header and the rows. The canvas is cleared first; `rows` are in the order they are listed. */
export function drawStage(ctx: Surface, layout: StageLayout, rows: readonly RowDraw[]): void {
    ctx.clearRect(0, 0, layout.width, layout.height);
    const textTop = Math.floor((layout.headH - GLYPH_HEIGHT * layout.dot) / 2);
    drawDotText(ctx, 'LEVEL', layout.meter.x, textTop, layout.dot, FM_PALETTE.textDim);
    drawDotText(ctx, 'KEY', layout.keys.x, textTop, layout.dot, FM_PALETTE.textDim);
    for (const column of layout.columns) drawDotText(ctx, column.title, column.x, textTop, layout.dot, FM_PALETTE.textDim);
    ctx.fillStyle = FM_PALETTE.rule;
    ctx.fillRect(0, layout.headH - 1, layout.width, 1);

    rows.forEach((row, index) => {
        const y = layout.headH + index * layout.rowH;
        if (index % 2 === 1) {
            ctx.fillStyle = FM_PALETTE.rowStripe;
            ctx.fillRect(0, y, layout.width, layout.rowH);
        }
        if (row.selected) {
            ctx.fillStyle = FM_PALETTE.rowSelected;
            ctx.fillRect(0, y, layout.width, layout.rowH);
        }
        drawMeter(ctx, layout, y, row);
        const ink = groupInk(row.spec.group);
        if (row.spec.group === 'rhythm') {
            drawRhythmCells(ctx, layout, y, row);
        } else {
            const lit = row.frame?.active ? row.frame.note : null;
            drawKeyboard(ctx, layout, y, lit, row.silenced ? FM_PALETTE.silenced : ink.on, row.silenced ? FM_PALETTE.silencedOff : FM_PALETTE.keyWhite, FM_PALETTE.keyBlack);
        }
        const textInk = row.silenced ? FM_PALETTE.silenced : row.frame?.active ? FM_PALETTE.text : FM_PALETTE.idle;
        const ty = y + Math.floor((layout.rowH - GLYPH_HEIGHT * layout.dot) / 2);
        for (const column of layout.columns) {
            const text = row.frame ? columnText(column.id, row.frame) : '';
            if (text) drawDotText(ctx, text, column.x, ty, layout.dot, textInk);
        }
    });
}

// ── spectrum

/** `count` bars (0 to 1) from the analyser's byte frequency data, spaced the way the ear is (a log scale), each the loudest bin it covers. */
export function spectrumBars(bins: ArrayLike<number>, count: number, sampleRate: number): number[] {
    const bars: number[] = [];
    const nyquist = sampleRate / 2;
    const lowHz = 40;
    const highHz = Math.min(nyquist, 16000);
    const binHz = nyquist / bins.length;
    for (let i = 0; i < count; i++) {
        const from = lowHz * Math.pow(highHz / lowHz, i / count);
        const to = lowHz * Math.pow(highHz / lowHz, (i + 1) / count);
        const first = Math.min(bins.length - 1, Math.floor(from / binHz));
        const last = Math.min(bins.length - 1, Math.max(first, Math.floor(to / binHz)));
        let top = 0;
        for (let bin = first; bin <= last; bin++) top = Math.max(top, bins[bin]);
        bars.push(top / 255);
    }
    return bars;
}

export function drawSpectrum(ctx: Surface, width: number, height: number, bars: readonly number[] | null, peaks: readonly number[] | null): void {
    ctx.clearRect(0, 0, width, height);
    if (!bars || bars.length === 0) return;
    const gap = 2;
    const barW = Math.max(1, Math.floor((width - gap * (bars.length - 1)) / bars.length));
    bars.forEach((value, i) => {
        const h = Math.round(value * (height - 2));
        const x = i * (barW + gap);
        ctx.fillStyle = FM_PALETTE.spectrum;
        ctx.fillRect(x, height - h, barW, h);
        const peak = peaks?.[i];
        if (peak !== undefined && peak > 0.02) {
            ctx.fillStyle = FM_PALETTE.spectrumPeak;
            ctx.fillRect(x, height - Math.round(peak * (height - 2)) - 1, barW, 1);
        }
    });
}
