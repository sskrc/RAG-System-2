/**
 * Humdrum `**kern` (`.krn`): a text grid, one tab-separated column (a spine) per voice or per
 * kind of data. `!!!KEY: value` lines are reference records, `!!` global comments, `*` lines
 * interpretations (`**kern` opens a spine, `*^` splits it, `*v` merges, `*-` ends it), `=` bars,
 * `!` local comments; anything else is data, a space-separated list of tokens per spine
 * (`4c#` a quarter-note C sharp, `8.ee-` a dotted eighth E flat, `4r` a rest, `[4e` a tied note).
 * The notes of the `**kern` spines are lifted into a piano roll; engraving is not attempted.
 * https://www.humdrum.org/rep/kern/
 */

import { MAX_ROLL_NOTES, type Roll, type RollNote } from './roll';

export interface KernRow {
    kind: 'data' | 'bar' | 'interp' | 'comment' | 'global';
    cells: string[];
}

export interface KernFile {
    references: [string, string][];
    rows: KernRow[];
    /** Spine names of the first `**` line. */
    spines: string[];
    roll: Roll;
    /** Rows beyond the ones read. */
    truncated: boolean;
}

const MAX_ROWS = 60_000;
const BASE: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };

/** `4.cc#` to a duration in quarter notes and a MIDI pitch (null for a rest). */
function readToken(token: string): { dur: number; pitch: number | null; grace: boolean } | null {
    if (token.includes('q') || token.includes('Q')) return { dur: 0, pitch: null, grace: true };
    const m = /(\d+)(\.*)/.exec(token);
    if (!m) return null;
    const recip = Number(m[1]);
    const dur = (recip === 0 ? 8 : 4 / recip) * (2 - 0.5 ** m[2].length);
    if (token.includes('r')) return { dur, pitch: null, grace: false };
    const letters = /[a-gA-G]+/.exec(token);
    if (!letters) return null;
    const first = letters[0][0];
    const n = letters[0].length;
    const lower = first === first.toLowerCase();
    const octave = lower ? 3 + n : 4 - n;
    const sharps = (token.match(/#/g) ?? []).length;
    const flats = (token.match(/-/g) ?? []).length;
    return { dur, pitch: 12 * (octave + 1) + BASE[first.toLowerCase()] + sharps - flats, grace: false };
}

export function parseKern(text: string): KernFile {
    const references: [string, string][] = [];
    const rows: KernRow[] = [];
    let spines: string[] = [];
    // Open spines: their kind and how far (quarter notes) each has got.
    let cols: { type: string; t: number; voice: number }[] = [];
    const notes: RollNote[] = [];
    const bars: number[] = [];
    const voices: string[] = [];
    let truncated = false;
    const open = new Map<string, RollNote>();

    for (const raw of text.split(/\r\n|\r|\n/)) {
        const line = raw.replace(/\s+$/, '');
        if (line === '') continue;
        if (line.startsWith('!!!')) {
            const kv = /^!!!([^:]*):\s*(.*)$/.exec(line);
            references.push(kv ? [kv[1].trim(), kv[2].trim()] : ['', line.slice(3)]);
            continue;
        }
        if (rows.length >= MAX_ROWS) { truncated = true; break; }
        if (line.startsWith('!!')) { rows.push({ kind: 'global', cells: [line.slice(2).trim()] }); continue; }
        const cells = line.split('\t');
        const head = cells[0];
        if (head.startsWith('**')) {
            cols = cells.map(c => {
                const kern = c === '**kern';
                if (kern) voices.push(`${voices.length + 1}`);
                return { type: c, t: 0, voice: kern ? voices.length - 1 : -1 };
            });
            if (spines.length === 0) spines = cells.map(c => c.slice(2));
            rows.push({ kind: 'interp', cells });
            continue;
        }
        if (head.startsWith('*')) {
            // Splits, merges and the end of spines change the column list.
            if (cells.some(c => c === '*^' || c === '*v' || c === '*-')) {
                const next: typeof cols = [];
                for (let i = 0; i < cells.length; i++) {
                    const col = cols[i] ?? { type: '', t: 0, voice: -1 };
                    if (cells[i] === '*^') next.push(col, { ...col });
                    else if (cells[i] === '*v') {
                        if (cells[i - 1] !== '*v') next.push(col);
                    } else if (cells[i] !== '*-') next.push(col);
                }
                cols = next;
            }
            rows.push({ kind: 'interp', cells });
            continue;
        }
        if (head.startsWith('=')) {
            rows.push({ kind: 'bar', cells });
            const t = cols.reduce((m, c) => Math.max(m, c.t), 0);
            if (bars[bars.length - 1] !== t) bars.push(t);
            continue;
        }
        if (head.startsWith('!')) { rows.push({ kind: 'comment', cells }); continue; }
        rows.push({ kind: 'data', cells });
        cells.forEach((cell, i) => {
            const col = cols[i];
            if (!col || col.voice < 0 || cell === '.' || cell === '') return;
            const [first] = cell.split(' ');
            const info = readToken(first);
            if (!info) return;
            if (!info.grace) {
                for (const token of cell.split(' ')) {
                    const one = readToken(token);
                    if (!one || one.pitch === null || notes.length >= MAX_ROLL_NOTES) continue;
                    const key = `${col.voice}:${one.pitch}`;
                    const tied = open.get(key);
                    if ((token.includes(']') || token.includes('_')) && tied) {
                        tied.dur += one.dur;
                        if (token.includes(']')) open.delete(key);
                        continue;
                    }
                    const note: RollNote = { start: col.t, dur: one.dur, pitch: one.pitch, voice: col.voice };
                    notes.push(note);
                    if (token.includes('[')) open.set(key, note);
                }
                col.t += info.dur;
            }
        });
    }
    const length = notes.reduce((m, n) => Math.max(m, n.start + n.dur), 0);
    return { references, rows, spines, roll: { voices, notes, bars: bars.filter(b => b > 0 && b < length), length }, truncated };
}
