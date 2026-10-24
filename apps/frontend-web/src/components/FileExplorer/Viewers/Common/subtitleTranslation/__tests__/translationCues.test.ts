import { describe, expect, it } from 'vitest';
import {
    captionAt,
    lineSplitter,
    mergeCues,
    parseStreamLine,
    planRequest,
    translatedRows,
    FILL_REQUEST_CUES,
    LOOKAHEAD_CUES,
    MAX_LINE_CHARS,
    type TranslatedCue,
} from '../translationCues';

const cue = (index: number, text = `t${index}`): TranslatedCue => ({ index, last: index, start: index * 2, end: index * 2 + 1.5, text, fallback: false });
const run = (from: number, to: number) => Array.from({ length: to - from }, (_, at) => cue(from + at));

describe('the stream lines', () => {
    it('reads the three kinds of line and drops what is none', () => {
        const batch = { total: 9, from: 0, cues: [{ index: 0, start: 0, end: 1, text: 'a', fallback: true }, { index: 'x' }, null] };
        const unit = { index: 3, last: 5, start: 6, end: 11, text: 'u', fallback: false };
        expect(parseStreamLine(JSON.stringify(batch))).toEqual({
            kind: 'cues',
            total: 9,
            cues: [{ index: 0, last: 0, start: 0, end: 1, text: 'a', fallback: true }],
        });
        // A unit tells its last cue; one that does not (or says one before its first) is a unit of one.
        expect(parseStreamLine(JSON.stringify({ total: 9, cues: [unit, { ...unit, last: 1 }] }))).toEqual({
            kind: 'cues',
            total: 9,
            cues: [unit, { ...unit, last: 3 }],
        });
        expect(parseStreamLine('{"done":true,"total":9}')).toEqual({ kind: 'done', total: 9 });
        expect(parseStreamLine('{"error":"translation_failed"}')).toEqual({ kind: 'error' });
        expect(parseStreamLine('{"cues":[]}')).toBeNull();
        expect(parseStreamLine('not json')).toBeNull();
        expect(parseStreamLine('3')).toBeNull();
    });

    it('splits what arrives in pieces into whole lines, and drops a line that never ends', () => {
        const lines = lineSplitter();
        expect(lines.push('{"a":1}\n{"b"')).toEqual(['{"a":1}']);
        expect(lines.push(':2}\n\n')).toEqual(['{"b":2}']);
        expect(lines.push('x'.repeat(MAX_LINE_CHARS + 1))).toEqual([]);
        expect(lines.push('still the same line\n{"c":3}\n')).toEqual(['{"c":3}']);
    });
});

describe('what to ask for next', () => {
    it('asks by time where nothing is known, and where the known cues are far behind', () => {
        expect(planRequest([], null, 12.5)).toEqual({ at: 12.5, count: 20 });
        expect(planRequest(run(0, 20), 100, 300)).toEqual({ at: 300, count: 20 });
        expect(planRequest(run(5, 25), 100, 1)).toEqual({ at: 1, count: 20 });
    });

    it('asks for the first cue missing ahead of the one on screen, and for nothing once the lookahead is there', () => {
        expect(planRequest(run(0, 20), 100, 3)).toEqual({ from: 20, count: 20 });
        expect(planRequest(run(0, LOOKAHEAD_CUES + 5), 100, 3)).toBeNull();
        // A hole is filled first.
        expect(planRequest([...run(0, 5), ...run(6, 40)], 100, 3)).toEqual({ from: 5, count: 20 });
    });

    it('counts the cues a unit joins as known', () => {
        // Units 0..2, 3..5, 6..8: nothing inside them is asked for; the cue after them is.
        const units = [0, 3, 6].map((index) => ({ ...cue(index), last: index + 2 }));
        expect(planRequest(units, 100, 1)).toEqual({ from: 9, count: 20 });
        expect(planRequest([...units, ...[9, 12, 15, 18, 21, 24, 27].map((index) => ({ ...cue(index), last: index + 2 }))], 100, 1)).toBeNull();
        expect(planRequest([units[0], units[2]], 100, 1)).toEqual({ from: 3, count: 20 });
    });

    it('stops at the end of the cues', () => {
        expect(planRequest(run(0, 20), 20, 38)).toBeNull();
        expect(planRequest(run(0, 20), 22, 38)).toEqual({ from: 20, count: 20 });
    });
});

describe('the cues known', () => {
    it('are merged by their number, the later answer winning', () => {
        const merged = mergeCues([cue(2), cue(0)], [cue(1), cue(2, 'new')]);
        expect(merged.map((item) => [item.index, item.text])).toEqual([[0, 't0'], [1, 't1'], [2, 'new']]);
    });

    it('show the one on screen, a little after it ends, and none between lines', () => {
        const cues = [cue(0), cue(1), cue(2)];
        expect(captionAt(cues, 0.5)?.index).toBe(0);
        expect(captionAt(cues, 1.7)?.index).toBe(0);
        // Cue 0 ends at 1.5; its tail runs on to where the next begins (2, less the lead).
        expect(captionAt(cues, 1.8)?.index).toBe(0);
        expect(captionAt(cues, 2.1)?.index).toBe(1);
        expect(captionAt(cues, 5.0)?.index).toBe(2);
        // Cue 2 ends at 5.5; its tail is 0.6.
        expect(captionAt(cues, 6.0)?.index).toBe(2);
        expect(captionAt(cues, 6.3)).toBeNull();
        expect(captionAt(cues, -3)).toBeNull();
        expect(captionAt([], 1)).toBeNull();
        expect(captionAt(cues, Number.NaN)).toBeNull();
    });

    it('keep a unit on screen for the whole of its time, and the next unit is the one after its last cue', () => {
        const unit = { ...cue(0), last: 2, start: 0, end: 6 };
        const after = { ...cue(3), start: 6.2, end: 8 };
        expect(captionAt([unit, after], 5.9)?.index).toBe(0);
        expect(captionAt([unit, after], 6.3)?.index).toBe(3);
        // A unit that is not the next one (cue 4, not 3) does not cut its tail short.
        expect(captionAt([unit, { ...cue(4), start: 7, end: 8 }], 6.5)?.index).toBe(0);
    });

    it('do not borrow a neighbour that is not the next cue', () => {
        // Cues 0 and 5 are known, 1..4 are not: cue 0 keeps its whole tail.
        const cues = [cue(0), cue(5)];
        expect(captionAt(cues, 1.9)?.index).toBe(0);
        expect(captionAt(cues, 2.05)?.index).toBe(0);
    });
});

describe('the whole transcript', () => {
    it('is asked for past the lookahead, from the playhead on and then what is before it', () => {
        // Cues 20..59 known, the playhead at cue 30: the lookahead is there, so the default asks for nothing...
        const known = run(20, 60);
        expect(planRequest(known, 100, 61)).toBeNull();
        // ...but the whole list asks for 60 onwards, in the larger size, and then for 0.
        expect(planRequest(known, 100, 61, true)).toEqual({ from: 60, count: FILL_REQUEST_CUES });
        expect(planRequest([...known, ...run(60, 100)], 100, 61, true)).toEqual({ from: 0, count: FILL_REQUEST_CUES });
        expect(planRequest(run(0, 100), 100, 61, true)).toBeNull();
    });
});

describe('the transcript list in another language', () => {
    const line = (id: string, start: number, end: number, text: string) => ({ id, start, end, text });
    const unit = (index: number, last: number, start: number, end: number, text: string, fallback = false): TranslatedCue => ({ index, last, start, end, text, fallback });

    it('says each sentence once, with the lines of the original it stands for', () => {
        const lines = [line('a', 0, 2, 'If you tap'), line('b', 2, 4, 'any fish.'), line('c', 4.5, 6, 'Next.')];
        const rows = translatedRows(lines, [unit(0, 3, 0, 4, 'どの魚でも。'), unit(4, 4, 4.5, 6, '次。')]);
        expect(rows.map((row) => [row.text, row.source, row.pending])).toEqual([
            ['どの魚でも。', 'If you tap any fish.', false],
            ['次。', 'Next.', false],
        ]);
        expect([rows[0].start, rows[0].end]).toEqual([0, 4]);
    });

    it('gives a line to the unit begun last, so the next sentence is its own line', () => {
        // The unit 0 ends at 1.3, after the next line begins (1.0): that line is the unit 1's.
        const lines = [line('a', 0, 1.3, 'こんにちは'), line('b', 1.0, 2.5, '四角'), line('c', 3, 4, '終わり')];
        const rows = translatedRows(lines, [unit(0, 0, 0, 1.3, 'A'), unit(1, 1, 1.0, 2.5, 'B'), unit(2, 2, 3, 4, 'C')]);
        expect(rows.map((row) => [row.text, row.source])).toEqual([['A', 'こんにちは'], ['B', '四角'], ['C', '終わり']]);
    });

    it('keeps a line the translation has not reached as the original, flagged, and one that fell back', () => {
        const lines = [line('a', 0, 2, 'one.'), line('b', 3, 4, 'two.'), line('c', 5, 6, 'three.')];
        const rows = translatedRows(lines, [unit(0, 0, 0, 2, '一。'), unit(1, 1, 3, 4, 'two.', true)]);
        expect(rows.map((row) => [row.text, row.pending])).toEqual([['一。', false], ['two.', true], ['three.', true]]);
        expect(translatedRows(lines, []).every((row) => row.pending)).toBe(true);
        expect(translatedRows([], [unit(0, 0, 0, 2, 'x')])).toEqual([]);
    });
});
