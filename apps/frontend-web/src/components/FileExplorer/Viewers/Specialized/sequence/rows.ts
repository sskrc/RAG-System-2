/**
 * One line of the sequence view as runs of spans.
 *
 * A line of 60-100 residues drawn one `<span>` per residue is thousands of
 * elements on screen at once; merging neighbours that share a colour and a
 * highlight brings that down to a handful per block. The block gap every ten
 * residues is its own segment so the grid stays a pure monospace column.
 */

import { bytesToString, firstMatchEndingAfter } from './seqOps';

export const BLOCK = 10;

/** 0 none, 1 inside the selected feature, 2 a motif match, 3 the current match. */
export type Mark = 0 | 1 | 2 | 3;

export interface Segment {
    text: string;
    /** Colour class from `key()`; -1 on gaps. */
    key: number;
    mark: Mark;
    gap?: boolean;
}

export interface RowInput {
    seq: Uint8Array;
    /** 0-based, half-open. `from` starts a block. */
    from: number;
    to: number;
    /** Colour class of a residue byte (the caller's palette index). */
    key: (byte: number) => number;
    /** Selected feature as 0-based half-open spans. */
    feature?: [number, number][];
    matches?: { starts: Int32Array; length: number; current: number };
}

export function rowMarks(input: RowInput): Uint8Array {
    const { from, to, feature, matches } = input;
    const marks = new Uint8Array(to - from);
    if (feature) {
        for (const [s, e] of feature) {
            const a = Math.max(s, from), b = Math.min(e, to);
            for (let i = a; i < b; i++) marks[i - from] = 1;
        }
    }
    if (matches && matches.starts.length) {
        const { starts, length, current } = matches;
        for (let k = firstMatchEndingAfter(starts, length, from); k < starts.length && starts[k] < to; k++) {
            const m = k === current ? 3 : 2;
            const a = Math.max(starts[k], from), b = Math.min(starts[k] + length, to);
            for (let i = a; i < b; i++) if (marks[i - from] < m) marks[i - from] = m;
        }
    }
    return marks;
}

export function buildRowSegments(input: RowInput): Segment[] {
    const { seq, from, to, key } = input;
    const marks = rowMarks(input);
    const out: Segment[] = [];
    let runStart = from;
    let runKey = -2;
    let runMark: Mark = 0;
    const flush = (end: number) => {
        if (end > runStart) out.push({ text: bytesToString(seq, runStart, end), key: runKey, mark: runMark });
    };
    for (let i = from; i < to; i++) {
        const k = key(seq[i]);
        const m = marks[i - from] as Mark;
        const blockStart = i > from && (i - from) % BLOCK === 0;
        if (blockStart || k !== runKey || m !== runMark) {
            flush(i);
            if (blockStart) out.push({ text: ' ', key: -1, mark: 0, gap: true });
            runStart = i;
            runKey = k;
            runMark = m;
        }
    }
    flush(to);
    return out;
}

/** A per-residue track (translation) as text with the same block gaps. */
export function blockedText(track: Uint8Array, from: number, to: number): string {
    let s = '';
    for (let i = from; i < to; i += BLOCK) {
        if (i > from) s += ' ';
        s += bytesToString(track, i, Math.min(to, i + BLOCK));
    }
    return s;
}

export interface QualRun {
    /** Residues covered. */
    width: number;
    /** Quality level from `level()`; -1 on gaps. */
    level: number;
    gap?: boolean;
}

/** Quality under a line, merged into runs of the same level. */
export function qualityRuns(qual: Uint8Array, from: number, to: number, level: (q: number) => number): QualRun[] {
    const out: QualRun[] = [];
    let cur: QualRun | null = null;
    for (let i = from; i < to; i++) {
        if (i > from && (i - from) % BLOCK === 0) {
            out.push({ width: 1, level: -1, gap: true });
            cur = null;
        }
        const l = i < qual.length ? level(qual[i]) : -1;
        if (cur && cur.level === l) cur.width++;
        else { cur = { width: 1, level: l }; out.push(cur); }
    }
    return out;
}
