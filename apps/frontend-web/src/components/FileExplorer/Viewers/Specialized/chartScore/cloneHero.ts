/**
 * Clone Hero / Guitar Hero `.chart`: INI-like sections `[Name]` with a body in braces.
 *
 * `[Song]` holds `Key = "value"` pairs (Name, Artist, Resolution = ticks per quarter note).
 * `[SyncTrack]` has `tick = B millibpm` and `tick = TS numerator [log2 denominator]`.
 * A track section (`[ExpertSingle]`, `[HardDrums]`, ...) has `tick = N lane length`: lanes 0-4
 * are the frets (green, red, yellow, blue, orange), 5 forces HOPO, 6 is tap, 7 an open note;
 * in drums 0 is the kick. `tick = S 2 length` is star power, `tick = E name` an event: not drawn.
 * https://github.com/TheNathannator/GuitarGame_ChartFormats
 */

import { LANE_FRETS } from './palette';
import {
    ChartError, MAX_NOTES, sortNotes,
    type BpmEvent, type RhythmChart, type RhythmNote, type RhythmSong,
} from './rhythm';
import { splitLines } from './text';

interface Section { name: string; lines: string[] }

function sections(text: string): Section[] {
    const out: Section[] = [];
    let cur: Section | null = null;
    for (const raw of splitLines(text)) {
        const line = raw.trim();
        const head = /^\[(.+)\]$/.exec(line);
        if (head) { cur = { name: head[1], lines: [] }; out.push(cur); continue; }
        if (cur && line && line !== '{' && line !== '}') cur.lines.push(line);
    }
    return out;
}

const unquote = (s: string) => s.trim().replace(/^"(.*)"$/, '$1');

export function parseCloneHero(text: string): RhythmSong {
    const all = sections(text);
    const song = new Map<string, string>();
    const meta: [string, string][] = [];
    for (const l of all.find(s => s.name === 'Song')?.lines ?? []) {
        const eq = l.indexOf('=');
        if (eq < 0) continue;
        const key = l.slice(0, eq).trim();
        song.set(key.toLowerCase(), unquote(l.slice(eq + 1)));
        meta.push([key, unquote(l.slice(eq + 1))]);
    }
    const res = Math.max(1, parseInt(song.get('resolution') ?? '', 10) || 192);
    const bpms: BpmEvent[] = [];
    const sigs: { beat: number; beats: number }[] = [{ beat: 0, beats: 4 }];
    for (const l of all.find(s => s.name === 'SyncTrack')?.lines ?? []) {
        const m = /^(\d+)\s*=\s*(B|TS)\s+(\d+)(?:\s+(\d+))?/.exec(l);
        if (!m) continue;
        const beat = Number(m[1]) / res;
        if (m[2] === 'B') {
            const bpm = Number(m[3]) / 1000;
            if (bpm > 0) bpms.push({ beat, bpm });
        } else sigs.push({ beat, beats: (4 * Number(m[3])) / 2 ** Number(m[4] ?? 2) });
    }
    bpms.sort((a, b) => a.beat - b.beat);
    if (bpms.length === 0 || bpms[0].beat > 0) bpms.unshift({ beat: 0, bpm: 120 });

    const charts: RhythmChart[] = [];
    for (const s of all) {
        if (!/^(Easy|Medium|Hard|Expert)/.test(s.name)) continue;
        const drums = /Drums/.test(s.name);
        const notes: RhythmNote[] = [];
        for (const l of s.lines) {
            const m = /^(\d+)\s*=\s*N\s+(\d+)(?:\s+(\d+))?/.exec(l);
            if (!m || notes.length >= MAX_NOTES) continue;
            const lane = Number(m[2]);
            const beat = Number(m[1]) / res;
            const len = Number(m[3] ?? 0) / res;
            const endBeat = len > 0.26 ? beat + len : undefined;
            if (lane === 7 || (drums && lane === 0)) {
                notes.push({ beat, lane: 0, width: 5, type: drums ? 'critical' : 'tap', endBeat });
            } else if (lane <= 4 && !drums) notes.push({ beat, lane, width: 1, type: endBeat ? 'hold' : 'tap', endBeat });
            else if (drums && lane >= 1 && lane <= 5) notes.push({ beat, lane: lane - 1, width: 1, type: 'tap' });
        }
        if (notes.length === 0) continue;
        sortNotes(notes);
        const last = notes[notes.length - 1].endBeat ?? notes[notes.length - 1].beat;
        const measures: number[] = [];
        sigs.sort((a, b) => a.beat - b.beat);
        let beat = 0;
        for (let i = 0; i < 100_000 && beat <= last; i++) {
            measures.push(beat);
            const sig = [...sigs].reverse().find(x => x.beat <= beat) ?? sigs[0];
            beat += sig.beats > 0 ? sig.beats : 4;
        }
        charts.push({
            id: s.name,
            label: s.name,
            lanes: LANE_FRETS.map((color, i) => ({ label: String(i + 1), color })),
            orientation: 'vertical',
            notes,
            measures,
            ranges: [],
            markers: bpms.filter(b => b.beat > 0).map(b => ({ beat: b.beat, label: `BPM ${Math.round(b.bpm * 100) / 100}` })),
        });
    }
    if (charts.length === 0) throw new ChartError('no tracks');
    return {
        format: 'Clone Hero',
        title: song.get('name') ?? '',
        artist: song.get('artist') ?? '',
        meta,
        bpms,
        stops: [],
        charts,
    };
}
