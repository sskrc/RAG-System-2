import { describe, expect, it } from 'vitest';
import { GLYPH_HEIGHT } from '../dotFont';
import { columnText, computeStageLayout, detuneText, drawSpectrum, drawStage, keyShape, spectrumBars, type RowDraw, type Surface } from '../fmDraw';
import { FM_PALETTE, PALETTE_GROUPS, groupInk } from '../palette';
import { PMD_CHANNELS } from '../pmdView';
import type { FmChannelFrame } from '../fmView';

interface Rect {
    x: number;
    y: number;
    w: number;
    h: number;
    color: string;
}

function recorder() {
    const rects: Rect[] = [];
    const cleared: number[][] = [];
    const ctx: Surface & { fillStyle: string } = {
        fillStyle: '',
        fillRect(x, y, w, h) {
            rects.push({ x, y, w, h, color: this.fillStyle });
        },
        clearRect(x, y, w, h) {
            cleared.push([x, y, w, h]);
        },
    };
    return { ctx, rects, cleared };
}

const spec = (id: string) => PMD_CHANNELS.find((one) => one.id === id)!;
const frame = (patch: Partial<FmChannelFrame> = {}): FmChannelFrame => ({ active: true, note: 48, noteText: 'o4C', level: 0.5, tone: 3, volume: 100, gate: 24, detune: 0, drums: null, ...patch });
const row = (id: string, patch: Partial<RowDraw> = {}): RowDraw => ({ spec: spec(id), frame: frame(), bar: 0, peak: 0, silenced: false, selected: false, ...patch });

describe('the layout', () => {
    it('is the whole FMDSP row on a wide canvas: a long meter, eight octaves of keys of four dots, every column', () => {
        const layout = computeStageLayout(900, 11, false);
        expect(layout.meter.segs).toBe(24);
        expect(layout.keys).toMatchObject({ octaves: 8, octaveFrom: 0, whiteW: 4 });
        expect(layout.columns.map((column) => column.id)).toEqual(['note', 'tone', 'volume', 'gate', 'detune']);
        expect(layout.height).toBe(layout.headH + 11 * layout.rowH);
    });

    it('keeps the key and drops the columns from the right when the canvas is narrower', () => {
        const medium = computeStageLayout(520, 11, false);
        const narrow = computeStageLayout(250, 11, true);
        expect(medium.columns.length).toBeLessThan(5);
        expect(medium.columns[0].id).toBe('note');
        expect(narrow.columns.length).toBeLessThan(5);
        expect(narrow.columns[0].id).toBe('note');
        expect(narrow.keys.octaves).toBe(6);
        expect(narrow.keys.octaveFrom).toBe(1);
    });

    it('never draws past the canvas, whatever its width, in either cut', () => {
        for (const narrow of [false, true]) {
            for (let width = 140; width <= 1400; width += 7) {
                const layout = computeStageLayout(width, 4, narrow);
                const right = Math.max(layout.keys.x + layout.keys.width, ...layout.columns.map((column) => column.x + column.width));
                // below the smallest plan the display has nothing smaller to give: that is allowed to overflow, not to be wider than the plan
                if (width >= 200) expect(right, `${narrow ? 'narrow' : 'wide'} ${width}`).toBeLessThanOrEqual(width);
                expect(layout.columns[0]?.id).toBe('note');
            }
        }
    });

    it('is smaller in the phone\'s cut: shorter rows, finer dots', () => {
        const wide = computeStageLayout(900, 3, false);
        const narrow = computeStageLayout(900, 3, true);
        expect(narrow.rowH).toBeLessThan(wide.rowH);
        expect(narrow.dot).toBeLessThan(wide.dot);
    });
});

describe('the keyboard', () => {
    const layout = computeStageLayout(900, 1, false);

    it('puts C of octave 4 at the fourth octave\'s first white key, and E two keys on', () => {
        const base = layout.keys.x + 4 * 7 * layout.keys.whiteW;
        expect(keyShape(48, layout.keys)).toEqual({ x: base, w: layout.keys.whiteW, black: false });
        expect(keyShape(52, layout.keys)).toEqual({ x: base + 2 * layout.keys.whiteW, w: layout.keys.whiteW, black: false });
    });

    it('puts a sharp between its two white keys and not on either', () => {
        const base = layout.keys.x + 4 * 7 * layout.keys.whiteW;
        const sharp = keyShape(49, layout.keys);
        expect(sharp.black).toBe(true);
        expect(sharp.x).toBeGreaterThan(base);
        expect(sharp.x + sharp.w).toBeLessThanOrEqual(base + 2 * layout.keys.whiteW);
        // it sits astride the line between C and D, not nearer one of them
        expect(Math.abs(sharp.x + sharp.w / 2 - (base + layout.keys.whiteW))).toBeLessThanOrEqual(1);
        const flat = keyShape(51, layout.keys);
        expect(Math.abs(flat.x + flat.w / 2 - (base + 2 * layout.keys.whiteW))).toBeLessThanOrEqual(1);
        // there is no black key between E and F, nor between B and C
        expect(keyShape(52, layout.keys).black).toBe(false);
        expect(keyShape(53, layout.keys).black).toBe(false);
    });

    it('moves up by seven white keys an octave', () => {
        expect(keyShape(60, layout.keys).x - keyShape(48, layout.keys).x).toBe(7 * layout.keys.whiteW);
    });

    it('shows a note below or above the keyboard on the key at that end', () => {
        const narrow = computeStageLayout(300, 1, true);
        expect(keyShape(3, narrow.keys).x).toBe(keyShape(narrow.keys.octaveFrom * 12, narrow.keys).x);
        expect(keyShape(95, narrow.keys).x).toBe(keyShape((narrow.keys.octaveFrom + narrow.keys.octaves) * 12 - 1, narrow.keys).x);
    });
});

describe('a drawn row', () => {
    const layout = computeStageLayout(900, 2, false);

    it('clears the canvas first and draws the header\'s titles', () => {
        const { ctx, rects, cleared } = recorder();
        drawStage(ctx, layout, []);
        expect(cleared).toEqual([[0, 0, layout.width, layout.height]]);
        // LEVEL, KEY and the five column titles are text: dots in the dim ink, in the header's band
        const dim = rects.filter((rect) => rect.color === FM_PALETTE.textDim);
        expect(dim.length).toBeGreaterThan(20);
        for (const rect of dim) expect(rect.y + rect.h).toBeLessThanOrEqual(layout.headH);
    });

    it('lights as many meter segments as the bar says, in the channel\'s own colour', () => {
        const { ctx, rects } = recorder();
        drawStage(ctx, layout, [row('fm1', { bar: 0.5, peak: 0.5 })]);
        const lit = rects.filter((rect) => rect.color === groupInk('fm').on && rect.w === layout.meter.segW && rect.h === layout.meter.height);
        expect(lit).toHaveLength(12);
        const off = rects.filter((rect) => rect.color === groupInk('fm').off && rect.w === layout.meter.segW);
        expect(off).toHaveLength(12);
    });

    it('turns the loud end of the meter to the warning colour', () => {
        const { ctx, rects } = recorder();
        drawStage(ctx, layout, [row('ssg1', { bar: 1, peak: 1 })]);
        const clip = rects.filter((rect) => rect.color === FM_PALETTE.clip && rect.w === layout.meter.segW);
        expect(clip.length).toBeGreaterThan(0);
        expect(clip.length).toBeLessThan(layout.meter.segs / 2);
    });

    it('marks the held peak on one segment above the bar', () => {
        const { ctx, rects } = recorder();
        drawStage(ctx, layout, [row('fm1', { bar: 0.25, peak: 0.75 })]);
        const peak = rects.filter((rect) => rect.color === groupInk('fm').peak && rect.w === layout.meter.segW);
        expect(peak).toHaveLength(1);
        expect(peak[0].x).toBe(layout.meter.x + 17 * (layout.meter.segW + layout.meter.gap));
    });

    it('lights the key of the note that sounds, and only that one', () => {
        const { ctx, rects } = recorder();
        drawStage(ctx, layout, [row('fm1', { frame: frame({ note: 52 }) })]);
        const shape = keyShape(52, layout.keys);
        const lit = rects.filter((rect) => rect.color === groupInk('fm').on && rect.h === layout.keys.whiteH);
        expect(lit).toHaveLength(1);
        expect(lit[0].x).toBe(shape.x);
    });

    it('lights no key for a rest, and none for a part that has ended', () => {
        for (const patch of [{ note: null }, { active: false }]) {
            const { ctx, rects } = recorder();
            drawStage(ctx, layout, [row('fm1', { frame: frame(patch) })]);
            expect(rects.filter((rect) => rect.color === groupInk('fm').on && rect.h === layout.keys.whiteH)).toEqual([]);
        }
    });

    it('draws a silenced channel in the silenced greys and in none of its own colours', () => {
        const { ctx, rects } = recorder();
        drawStage(ctx, layout, [row('fm1', { bar: 0.6, peak: 0.8, silenced: true })]);
        const own = Object.values(groupInk('fm'));
        expect(rects.filter((rect) => own.includes(rect.color))).toEqual([]);
        expect(rects.some((rect) => rect.color === FM_PALETTE.silenced)).toBe(true);
    });

    it('shades the row the tone panel is showing', () => {
        const { ctx, rects } = recorder();
        drawStage(ctx, layout, [row('fm1'), row('fm2', { selected: true })]);
        const selected = rects.filter((rect) => rect.color === FM_PALETTE.rowSelected);
        expect(selected).toHaveLength(1);
        expect(selected[0].y).toBe(layout.headH + layout.rowH);
    });

    it('writes the key, tone, volume, gate and detune in the columns, in the text colour while it plays', () => {
        const { ctx, rects } = recorder();
        drawStage(ctx, layout, [row('fm1', { frame: frame({ detune: -12 }) })]);
        const text = rects.filter((rect) => rect.color === FM_PALETTE.text);
        expect(text.length).toBeGreaterThan(30);
        // every dot of text is inside its column, in this row
        const top = layout.headH;
        for (const rect of text) {
            expect(rect.y).toBeGreaterThanOrEqual(top);
            expect(rect.y + rect.h).toBeLessThanOrEqual(top + layout.rowH);
        }
    });

    it('writes nothing in the columns of a row that has no frame yet, and the idle ink for a part that has ended', () => {
        const none = recorder();
        drawStage(none.ctx, layout, [row('fm1', { frame: null })]);
        expect(none.rects.filter((rect) => rect.color === FM_PALETTE.text || rect.color === FM_PALETTE.idle)).toEqual([]);
        const ended = recorder();
        drawStage(ended.ctx, layout, [row('fm1', { frame: frame({ active: false, noteText: 'S', note: null }) })]);
        expect(ended.rects.some((rect) => rect.color === FM_PALETTE.idle)).toBe(true);
        expect(ended.rects.some((rect) => rect.color === FM_PALETTE.text)).toBe(false);
    });

    it('draws the rhythm as six cells lit by the sounds that play, and no keyboard', () => {
        const { ctx, rects } = recorder();
        const drums = ['BD', 'SD', 'TOP', 'HH', 'TOM', 'RIM'].map((name, i) => ({ name, level: i === 0 ? 0.9 : 0, playing: i === 0 }));
        drawStage(ctx, layout, [row('rhythm', { frame: frame({ note: null, noteText: '', drums }) })]);
        const ink = groupInk('rhythm');
        const cells = rects.filter((rect) => rect.h === layout.keys.whiteH && (rect.color === ink.on || rect.color === ink.off));
        expect(cells).toHaveLength(6);
        expect(cells.filter((cell) => cell.color === ink.on)).toHaveLength(1);
        expect(rects.some((rect) => rect.color === FM_PALETTE.keyWhite)).toBe(false);
    });

    it('writes in no colour the palette does not hold', () => {
        const { ctx, rects } = recorder();
        const rows = PMD_CHANNELS.slice(0, 11).map((one, i) => row(one.id, { bar: (i % 5) / 4, peak: 1, silenced: i % 3 === 0, selected: i === 4, frame: i === 6 ? null : frame({ note: 40 + i }) }));
        drawStage(ctx, computeStageLayout(900, rows.length, false), rows);
        const allowed = new Set<string>([...Object.values(FM_PALETTE), ...PALETTE_GROUPS.flatMap((group) => Object.values(groupInk(group)))]);
        const strangers = [...new Set(rects.map((rect) => rect.color))].filter((color) => !allowed.has(color));
        expect(strangers).toEqual([]);
    });
});

describe('the numbers in a column', () => {
    it('are three digits, with the detune\'s sign before it', () => {
        const f = frame({ tone: 3, volume: 100, gate: 24, detune: -12, noteText: 'o4C+' });
        expect(columnText('note', f)).toBe('o4C+');
        expect(columnText('tone', f)).toBe('003');
        expect(columnText('volume', f)).toBe('100');
        expect(columnText('gate', f)).toBe('024');
        expect(columnText('detune', f)).toBe('-012');
        expect(detuneText(7)).toBe('+007');
        expect(detuneText(0)).toBe(' 000');
    });

    it('are empty for a channel that has none of them (the rhythm has no tone number)', () => {
        const f = frame({ tone: null, volume: null, gate: null, detune: null });
        expect(['tone', 'volume', 'gate', 'detune'].map((id) => columnText(id as 'tone', f))).toEqual(['', '', '', '']);
    });

    it('keep a number that is too big or too small to three digits (a damaged song cannot widen the column)', () => {
        const f = frame({ tone: 123456, volume: -5, detune: 99999 });
        expect(columnText('tone', f)).toBe('999');
        expect(columnText('volume', f)).toBe('000');
        expect(columnText('detune', f)).toBe('+999');
    });
});

describe('the spectrum', () => {
    it('takes the loudest bin of each band, on a log scale from 40 Hz, as a share of the largest value', () => {
        const bins = new Uint8Array(1024);
        // 1 kHz at a 44.1 kHz rate is bin 1000 / (22050 / 1024) = about 46
        bins[46] = 255;
        const bars = spectrumBars(bins, 48, 44100);
        expect(bars).toHaveLength(48);
        expect(Math.max(...bars)).toBe(1);
        const at = bars.indexOf(1);
        // 40 Hz * (16000/40)^(i/48): the bar for 1 kHz is bar 25
        expect(at).toBeGreaterThanOrEqual(24);
        expect(at).toBeLessThanOrEqual(26);
        expect(bars.filter((value) => value > 0)).toHaveLength(1);
    });

    it('draws a bar per value, and nothing for no data', () => {
        const { ctx, rects, cleared } = recorder();
        drawSpectrum(ctx, 480, 56, [0, 0.5, 1], null);
        expect(cleared).toEqual([[0, 0, 480, 56]]);
        expect(rects).toHaveLength(3);
        expect(rects.every((rect) => rect.color === FM_PALETTE.spectrum)).toBe(true);
        const none = recorder();
        drawSpectrum(none.ctx, 480, 56, null, null);
        expect(none.rects).toEqual([]);
    });

    it('marks the held peaks above the bars', () => {
        const { ctx, rects } = recorder();
        drawSpectrum(ctx, 480, 56, [0.2, 0.2], [0.8, 0]);
        expect(rects.filter((rect) => rect.color === FM_PALETTE.spectrumPeak)).toHaveLength(1);
    });
});

describe('the dot height', () => {
    it('is the dot font\'s seven rows in every layout, so the text fits the row it is in', () => {
        for (const narrow of [false, true]) {
            const layout = computeStageLayout(600, 1, narrow);
            expect(GLYPH_HEIGHT * layout.dot).toBeLessThanOrEqual(layout.rowH);
        }
    });
});
