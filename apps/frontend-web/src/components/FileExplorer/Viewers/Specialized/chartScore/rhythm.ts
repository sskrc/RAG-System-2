/**
 * What the rhythm-game parsers (BMS, bmson, StepMania, TJA, SUS / USC,
 * Clone Hero) all produce: notes at a position in quarter-note beats, on a
 * lane, with a type. One drawing routine (rhythmDraw.ts) paints every one.
 */

export type NoteType =
    | 'tap' | 'hold' | 'mine' | 'roll' | 'flick' | 'critical' | 'guide'
    | 'don' | 'ka' | 'bigDon' | 'bigKa' | 'drumroll' | 'bigDrumroll' | 'balloon';

export interface RhythmNote {
    /** Position in quarter notes from the start of the chart. */
    beat: number;
    /** Left edge, in lanes. */
    lane: number;
    /** Width in lanes (1 for a key, more for a Sekai note or an open guitar note). */
    width: number;
    type: NoteType;
    /** A hold, a roll, a slide or a balloon lasts until this beat. */
    endBeat?: number;
    /** A slide: the points it passes, drawn as a ribbon. */
    path?: { beat: number; lane: number; width: number }[];
    /** Balloon: hits to pop. */
    hits?: number;
}

export interface LaneSpec {
    label: string;
    /** Colour of the notes on this lane (a type with its own colour wins). */
    color: string;
}

export interface BpmEvent { beat: number; bpm: number }
export interface StopEvent { beat: number; sec: number }
export interface Marker { beat: number; label: string }
export interface BeatRange { from: number; to: number }

export interface RhythmChart {
    id: string;
    /** Difficulty and level, as the file names them. */
    label: string;
    lanes: LaneSpec[];
    orientation: 'vertical' | 'horizontal';
    notes: RhythmNote[];
    /** Beats at which a measure starts. */
    measures: number[];
    /** TJA: the gogo-time stretches. */
    ranges: BeatRange[];
    /** Speed changes and similar, written next to the chart. */
    markers: Marker[];
    /** BPM changes of this chart when it has its own (else the song's). */
    bpms?: BpmEvent[];
    stops?: StopEvent[];
}

export interface RhythmSong {
    format: string;
    title: string;
    artist: string;
    /** Header fields, in the file's order, for the info table. */
    meta: [string, string][];
    bpms: BpmEvent[];
    stops: StopEvent[];
    charts: RhythmChart[];
    /** Why the chart list may be shorter than the file's. */
    notes?: string[];
    /** BMS: the largest `#RANDOM n`. The chart drawn is one roll of the dice; 1..randomMax picks which. */
    randomMax?: number;
}

export class ChartError extends Error {}

export const MAX_NOTES = 200_000;

/** Seconds at `beat`, walking the BPM changes and the stops. */
function timeAt(beat: number, bpms: BpmEvent[], stops: StopEvent[]): number {
    const events = [...bpms].sort((a, b) => a.beat - b.beat);
    let bpm = events.length && events[0].beat <= 0 ? events[0].bpm : 120;
    let cursor = 0;
    let sec = 0;
    for (const e of events) {
        if (e.beat <= 0) continue;
        if (e.beat >= beat) break;
        if (bpm > 0) sec += ((e.beat - cursor) * 60) / bpm;
        cursor = e.beat;
        bpm = e.bpm;
    }
    if (bpm > 0) sec += ((beat - cursor) * 60) / bpm;
    for (const s of stops) if (s.beat < beat) sec += s.sec;
    return sec;
}

export interface ChartStats {
    notes: number;
    holds: number;
    mines: number;
    seconds: number;
    minBpm: number;
    maxBpm: number;
    bpmChanges: number;
    measures: number;
    lastBeat: number;
}

export function chartStats(song: RhythmSong, chart: RhythmChart): ChartStats {
    const bpms = chart.bpms ?? song.bpms;
    const stops = chart.stops ?? song.stops;
    let notes = 0;
    let holds = 0;
    let mines = 0;
    let lastBeat = 0;
    for (const n of chart.notes) {
        if (n.type === 'mine') mines++;
        else {
            notes++;
            if (n.endBeat !== undefined && n.endBeat > n.beat) holds++;
        }
        lastBeat = Math.max(lastBeat, n.endBeat ?? n.beat);
    }
    const values = bpms.map(b => b.bpm).filter(v => v > 0);
    return {
        notes,
        holds,
        mines,
        seconds: timeAt(lastBeat, bpms, stops),
        minBpm: values.length ? Math.min(...values) : 0,
        maxBpm: values.length ? Math.max(...values) : 0,
        bpmChanges: Math.max(0, new Set(values).size - 1),
        measures: chart.measures.filter(m => m <= lastBeat).length,
        lastBeat,
    };
}

/** Measure start beats for a list of measure lengths (in beats), up to `endBeat`. */
export function measureStarts(lengthOf: (index: number) => number, endBeat: number): number[] {
    const out: number[] = [];
    let beat = 0;
    for (let i = 0; i < 100_000 && beat <= endBeat; i++) {
        out.push(beat);
        const len = lengthOf(i);
        beat += len > 0 ? len : 4;
    }
    return out;
}

export function sortNotes(notes: RhythmNote[]): RhythmNote[] {
    return notes.sort((a, b) => a.beat - b.beat || a.lane - b.lane);
}
