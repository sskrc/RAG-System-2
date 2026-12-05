/**
 * MML (`.mml`, Music Macro Language), the basic dialect only.
 *
 * `A t120 o4 l8 cdefg>c<b&b r4`: a channel name (A-H, or any capitals) opens a line, then
 * commands: `c d e f g a b` notes with `+` `#` `-` and a length (`c8.` a dotted eighth), `r` rest,
 * `o4` octave, `<` `>` octave down and up, `l8` default length, `t120` tempo, `v` volume,
 * `&` and `^` ties, `[ ... ]3` loops. Lines without a channel continue the one before.
 * Everything a dialect adds (`@` voices, macros, `$` loops of one engine) is skipped.
 */

import { MAX_ROLL_NOTES, type Roll, type RollNote } from './roll';

export interface MmlChannel {
    name: string;
    mml: string;
    notes: number;
    beats: number;
    tempos: number[];
}

export interface MmlFile {
    directives: [string, string][];
    channels: MmlChannel[];
    roll: Roll;
}

const SEMI: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
const MAX_EXPANDED = 200_000;

/** Unroll `[ ... ]n` (nested too), up to a size limit. */
function expandLoops(src: string): string {
    let s = src;
    for (let guard = 0; guard < 8; guard++) {
        const re = /\[([^[\]]*)\](\d*)/;
        let m = re.exec(s);
        if (!m) break;
        while (m) {
            const times = m[2] ? Math.min(Number(m[2]), 64) : 2;
            const body = m[1].replace(/[|/:]/g, '');
            s = s.slice(0, m.index) + body.repeat(Math.max(1, times)) + s.slice(m.index + m[0].length);
            if (s.length > MAX_EXPANDED) return s.slice(0, MAX_EXPANDED);
            m = re.exec(s);
        }
    }
    return s.replace(/[[\]]/g, '');
}

function compile(name: string, mml: string, voice: number, into: RollNote[]): MmlChannel {
    const s = expandLoops(mml);
    let octave = 4;
    let defLen = 4;
    let defDots = 0;
    let t = 0;
    let last: RollNote | null = null;
    let tie = false;
    let count = 0;
    const tempos: number[] = [];
    const length = (i: number): { beats: number; next: number } | null => {
        const m = /^(\d*)(\.*)/.exec(s.slice(i));
        if (!m) return null;
        const len = m[1] ? Number(m[1]) : defLen;
        const dots = m[1] ? m[2].length : m[2].length || defDots;
        if (!len || len > 192) return null;
        return { beats: (4 / len) * (2 - 0.5 ** dots), next: i + m[0].length };
    };
    for (let i = 0; i < s.length;) {
        const c = s[i].toLowerCase();
        i++;
        if (c in SEMI) {
            let semi = SEMI[c];
            while (s[i] === '+' || s[i] === '#' || s[i] === '-') { semi += s[i] === '-' ? -1 : 1; i++; }
            const len = length(i);
            if (!len) continue;
            i = len.next;
            const pitch = 12 * (octave + 1) + semi;
            if (tie && last && last.pitch === pitch) last.dur += len.beats;
            else if (into.length < MAX_ROLL_NOTES) {
                last = { start: t, dur: len.beats, pitch, voice };
                into.push(last);
                count++;
            }
            tie = false;
            t += len.beats;
        } else if (c === 'r' || c === 'p') {
            const len = length(i);
            if (!len) continue;
            i = len.next;
            t += len.beats;
            tie = false;
        } else if (c === '&') tie = true;
        else if (c === '^') {
            const len = length(i);
            if (!len) continue;
            i = len.next;
            if (last) last.dur += len.beats;
            t += len.beats;
        } else if (c === '>') octave++;
        else if (c === '<') octave--;
        else if (c === 'o' || c === 'l' || c === 't' || c === 'v' || c === 'q' || c === '@') {
            const m = /^(-?\d+)(\.*)/.exec(s.slice(i));
            if (!m) continue;
            i += m[0].length;
            const v = Number(m[1]);
            if (c === 'o') octave = Math.max(0, Math.min(9, v));
            else if (c === 'l' && v > 0) { defLen = v; defDots = m[2].length; }
            else if (c === 't' && v > 0 && tempos[tempos.length - 1] !== v) tempos.push(v);
        }
    }
    return { name, mml, notes: count, beats: t, tempos };
}

export function parseMml(text: string): MmlFile {
    const directives: [string, string][] = [];
    const order: string[] = [];
    const bodies = new Map<string, string>();
    let current = 'A';
    const stripped = text.replace(/\/\*[\s\S]*?\*\//g, '');
    for (const raw of stripped.split(/\r\n|\r|\n/)) {
        const line = raw.replace(/(\/\/|;).*$/, '').trim();
        if (!line) continue;
        const d = /^#\s*(\w+)\s*(.*)$/.exec(line);
        if (d) { directives.push([d[1], d[2].replace(/^"(.*)"$/, '$1')]); continue; }
        const ch = /^([A-Z]{1,2})\s+(\S.*)$/.exec(line);
        let body = line;
        if (ch) { current = ch[1]; body = ch[2]; }
        if (!bodies.has(current)) { bodies.set(current, ''); order.push(current); }
        bodies.set(current, `${bodies.get(current)} ${body}`);
    }
    const notes: RollNote[] = [];
    const channels = order.map((name, i) => compile(name, (bodies.get(name) ?? '').trim(), i, notes));
    const length = channels.reduce((m, c) => Math.max(m, c.beats), 0);
    return { directives, channels, roll: { voices: order, notes, bars: [], length } };
}
