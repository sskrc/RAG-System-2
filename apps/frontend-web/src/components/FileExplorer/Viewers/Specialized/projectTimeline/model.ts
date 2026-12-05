// The one shape every project-file parser hands to the timeline view.
//
// All times are seconds on the project's own timeline, whatever the file
// counts in (frames, ticks, beats, samples, `1001/30000s`); each parser
// converts once, here at the edge, so the view never has to know.

export type ClipKind = 'video' | 'audio' | 'midi' | 'text' | 'image' | 'transition' | 'gap' | 'other';

export interface MidiNote {
    /** Seconds from the start of the clip. */
    start: number;
    length: number;
    /** MIDI key number, 0..127. */
    key: number;
    velocity: number;
}

export interface TimelineClip {
    /** Seconds on the timeline. */
    start: number;
    length: number;
    name: string;
    kind: ClipKind;
    /** Label / value pairs for the detail pane (source file, in/out, effects ...). */
    details: [string, string][];
    notes?: MidiNote[];
}

export interface TimelineTrack {
    name: string;
    kind: ClipKind;
    clips: TimelineClip[];
    /** Plug-ins and devices on the track, in signal order. */
    devices: string[];
    details: [string, string][];
}

export interface TimelineMarker {
    time: number;
    name: string;
}

export interface Timeline {
    name: string;
    tracks: TimelineTrack[];
    markers: TimelineMarker[];
    /** Seconds the ruler's zero stands for (an EDL that starts at 01:00:00:00). */
    offset: number;
    meta: [string, string][];
}

export interface ProjectTable {
    title: string;
    columns: string[];
    rows: string[][];
}

export interface ProjectModel {
    /** Format name for the bar ("CMX3600 EDL", "Ableton Live Set"). */
    format: string;
    meta: [string, string][];
    timelines: Timeline[];
    /** Files the project points at. */
    media: string[];
    tables: ProjectTable[];
    /** The text the parser read (decompressed XML, JSON, EDL), capped. */
    source: string;
    /** Things the parser had to leave out or guess. */
    warnings: string[];
}

/** Clips kept per timeline; the rest are counted, not drawn. */
export const MAX_CLIPS = 6000;
const MAX_SOURCE_CHARS = 1_500_000;

export const capSource = (text: string): string =>
    text.length > MAX_SOURCE_CHARS ? text.slice(0, MAX_SOURCE_CHARS) : text;

export function newTrack(name: string, kind: ClipKind): TimelineTrack {
    return { name, kind, clips: [], devices: [], details: [] };
}

export function emptyModel(format: string, source: string): ProjectModel {
    return { format, meta: [], timelines: [], media: [], tables: [], source: capSource(source), warnings: [] };
}

/** A clip's own end, for the timeline's extent. */
const clipEnd = (c: TimelineClip) => c.start + c.length;

/** Where the last clip or marker ends. */
export function timelineExtent(tl: Timeline): number {
    let end = 0;
    for (const tr of tl.tracks) for (const c of tr.clips) end = Math.max(end, clipEnd(c));
    for (const m of tl.markers) end = Math.max(end, m.time);
    return end;
}

export const num = (v: unknown, fallback = 0): number => {
    const n = typeof v === 'number' ? v : typeof v === 'string' ? Number.parseFloat(v) : Number.NaN;
    return Number.isFinite(n) ? n : fallback;
};

export const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');

/** Dominant kind of a track from its clips. */
export function dominantKind(clips: TimelineClip[], fallback: ClipKind = 'other'): ClipKind {
    const count = new Map<ClipKind, number>();
    for (const c of clips) {
        if (c.kind === 'gap' || c.kind === 'transition') continue;
        count.set(c.kind, (count.get(c.kind) ?? 0) + 1);
    }
    let best: ClipKind = fallback;
    let bestN = 0;
    for (const [k, n] of count) if (n > bestN) { best = k; bestN = n; }
    return best;
}
