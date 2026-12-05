/**
 * SUS (Sliding Universal Score, the text chart format Project SEKAI's fan tools read) and USC
 * (the JSON the Sonolus and Chart Cube editors write).
 *
 * SUS: `#TITLE "x"` header lines, `#BPM01: 120` definitions and `#mmmcc:data` lines (mmm the
 * measure; data a string of two-character objects spread over it). `02` is the measure's length
 * in beats, `08` a BPM change, `1L` taps, `3Lc` slides (L the lane, c the channel that tells
 * two slides apart), `4Lc` guides, `5L` air (flicks). An object is a type digit and a width digit;
 * lanes and widths are hex.
 * USC: `objects` of `bpm`, `single`, `slide` (connections: start, tick, attach, end), `damage`
 * and `guide`; a lane is the centre of the note and `size` its half width, over 12 lanes.
 */

import { LANE_SEKAI } from './palette';
import {
    ChartError, MAX_NOTES, sortNotes,
    type BpmEvent, type RhythmChart, type RhythmNote, type RhythmSong,
} from './rhythm';
import { splitLines } from './text';

const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

const sekaiLanes = (count: number, labelOf: (i: number) => string) =>
    [...Array(count).keys()].map(i => ({ label: labelOf(i), color: LANE_SEKAI }));

export function parseSus(text: string): RhythmSong {
    const header = new Map<string, string>();
    const bpmDefs = new Map<string, number>();
    const lengths = new Map<number, number>();
    const rows: { measure: number; channel: string; data: string }[] = [];
    for (const raw of splitLines(text)) {
        const line = raw.trim();
        if (!line.startsWith('#')) continue;
        const data = /^#(\d{3})([0-9A-Za-z]{2,3})\s*:\s*(.*)$/.exec(line);
        if (data) {
            if (data[2] === '02') {
                const v = parseFloat(data[3]);
                if (v > 0) lengths.set(Number(data[1]), v);
            } else if (rows.length < 300_000) rows.push({ measure: Number(data[1]), channel: data[2], data: data[3].trim() });
            continue;
        }
        const def = /^#BPM([0-9A-Za-z]{2})\s*:\s*([\d.]+)/i.exec(line);
        if (def) { bpmDefs.set(def[1].toUpperCase(), parseFloat(def[2])); continue; }
        const head = /^#([A-Za-z_]+)\s*:?\s*(.*)$/.exec(line);
        if (head && !header.has(head[1].toUpperCase())) header.set(head[1].toUpperCase(), head[2].replace(/^"(.*)"$/, '$1'));
    }
    if (rows.length === 0) throw new ChartError('no data lines');

    const last = rows.reduce((m, r) => Math.max(m, r.measure), 0);
    const starts: number[] = [];
    let at = 0;
    for (let m = 0; m <= last + 1; m++) {
        starts.push(at);
        at += lengths.get(m) ?? 4;
    }
    const bpms: BpmEvent[] = [];
    const notes: RhythmNote[] = [];
    const slideEvents = new Map<string, { beat: number; lane: number; width: number; kind: string; guide: boolean }[]>();
    for (const r of rows) {
        const len = lengths.get(r.measure) ?? 4;
        const n = Math.floor(r.data.length / 2);
        const t = r.channel[0];
        for (let i = 0; i < n; i++) {
            const a = r.data[i * 2];
            const b = r.data[i * 2 + 1];
            const beat = starts[r.measure] + (i / n) * len;
            if (r.channel === '08') {
                const v = bpmDefs.get((a + b).toUpperCase());
                if (v && v > 0) bpms.push({ beat, bpm: v });
                continue;
            }
            if (a === '0' && b === '0') continue;
            const lane = parseInt(r.channel[1], 16);
            const width = parseInt(b, 16) || 1;
            if (!Number.isFinite(lane) || notes.length >= MAX_NOTES) continue;
            if (t === '1') {
                const type = a === '2' ? 'critical' : a === '3' ? 'flick' : a === '4' ? 'mine' : 'tap';
                notes.push({ beat, lane, width, type });
            } else if (t === '5') notes.push({ beat, lane, width, type: 'flick' });
            else if ((t === '3' || t === '4') && r.channel.length === 3) {
                const key = `${t}${r.channel[2]}`;
                const list = slideEvents.get(key) ?? [];
                list.push({ beat, lane, width, kind: a, guide: t === '4' });
                slideEvents.set(key, list);
            }
        }
    }
    for (const list of slideEvents.values()) {
        list.sort((x, y) => x.beat - y.beat);
        let path: typeof list = [];
        for (const e of list) {
            if (e.kind === '1') path = [e];
            else if (path.length) {
                path.push(e);
                if (e.kind === '2') {
                    notes.push({
                        beat: path[0].beat,
                        lane: path[0].lane,
                        width: path[0].width,
                        type: path[0].guide ? 'guide' : 'hold',
                        endBeat: e.beat,
                        path: path.map(p => ({ beat: p.beat, lane: p.lane, width: p.width })),
                    });
                    path = [];
                }
            }
        }
    }
    const base = parseFloat(header.get('BASEBPM') ?? '') || parseFloat(header.get('BPM') ?? '') || 120;
    const sorted = bpms.sort((x, y) => x.beat - y.beat);
    const events = sorted.length && sorted[0].beat <= 0 ? sorted : [{ beat: 0, bpm: base }, ...sorted];
    const chart: RhythmChart = {
        id: 'main',
        label: header.get('PLAYLEVEL') ?? header.get('DIFFICULTY') ?? '',
        lanes: sekaiLanes(16, i => i.toString(16).toUpperCase()),
        orientation: 'vertical',
        notes: sortNotes(notes),
        measures: starts.slice(0, last + 1),
        ranges: [],
        markers: events.filter(e => e.beat > 0).map(e => ({ beat: e.beat, label: `BPM ${Math.round(e.bpm * 100) / 100}` })),
    };
    const shown = ['TITLE', 'ARTIST', 'DESIGNER', 'WAVE', 'WAVEOFFSET', 'JACKET', 'BASEBPM', 'PLAYLEVEL', 'DIFFICULTY', 'GENRE'];
    return {
        format: 'SUS',
        title: header.get('TITLE') ?? '',
        artist: header.get('ARTIST') ?? '',
        meta: shown.filter(k => header.get(k)).map(k => [k, header.get(k) as string] as [string, string]),
        bpms: events,
        stops: [],
        charts: [chart],
    };
}

// ───────────────────────── USC ─────────────────────────

interface UscPoint { beat?: number; lane?: number; size?: number; critical?: boolean; type?: string }

const uscLeft = (p: UscPoint) => num(p.lane, 0) - num(p.size, 0.5) + 6;
const uscWidth = (p: UscPoint) => Math.max(0.5, num(p.size, 0.5) * 2);

export function parseUsc(text: string): RhythmSong {
    let json: unknown;
    try {
        json = JSON.parse(text);
    } catch {
        throw new ChartError('not JSON');
    }
    const root = json && typeof json === 'object' ? (json as Record<string, unknown>) : {};
    const usc = (root.usc && typeof root.usc === 'object' ? root.usc : root) as Record<string, unknown>;
    if (!Array.isArray(usc.objects)) throw new ChartError('no objects');
    const bpms: BpmEvent[] = [];
    const notes: RhythmNote[] = [];
    for (const o of usc.objects as Record<string, unknown>[]) {
        if (!o || typeof o !== 'object' || notes.length >= MAX_NOTES) continue;
        const beat = num(o.beat, 0);
        if (o.type === 'bpm') {
            const bpm = num(o.bpm, 0);
            if (bpm > 0) bpms.push({ beat, bpm });
        } else if (o.type === 'single') {
            const flick = o.direction === 'up' || o.direction === 'left' || o.direction === 'right';
            notes.push({
                beat, lane: uscLeft(o), width: uscWidth(o),
                type: flick ? 'flick' : o.critical ? 'critical' : 'tap',
            });
        } else if (o.type === 'damage') {
            notes.push({ beat, lane: uscLeft(o), width: uscWidth(o), type: 'mine' });
        } else if (o.type === 'slide' && Array.isArray(o.connections)) {
            const pts = (o.connections as UscPoint[]).filter(p => p && typeof p === 'object');
            if (pts.length < 2) continue;
            notes.push({
                beat: num(pts[0].beat, 0), lane: uscLeft(pts[0]), width: uscWidth(pts[0]),
                type: o.critical ? 'critical' : 'hold',
                endBeat: num(pts[pts.length - 1].beat, 0),
                path: pts.map(p => ({ beat: num(p.beat, 0), lane: uscLeft(p), width: uscWidth(p) })),
            });
        } else if (o.type === 'guide' && Array.isArray(o.midpoints)) {
            const pts = (o.midpoints as UscPoint[]).filter(p => p && typeof p === 'object');
            if (pts.length < 2) continue;
            notes.push({
                beat: num(pts[0].beat, 0), lane: uscLeft(pts[0]), width: uscWidth(pts[0]), type: 'guide',
                endBeat: num(pts[pts.length - 1].beat, 0),
                path: pts.map(p => ({ beat: num(p.beat, 0), lane: uscLeft(p), width: uscWidth(p) })),
            });
        }
    }
    if (notes.length === 0 && bpms.length === 0) throw new ChartError('no notes');
    const lastBeat = notes.reduce((m, n) => Math.max(m, n.endBeat ?? n.beat), 0);
    bpms.sort((x, y) => x.beat - y.beat);
    const events = bpms.length && bpms[0].beat <= 0 ? bpms : [{ beat: 0, bpm: 120 }, ...bpms];
    const chart: RhythmChart = {
        id: 'main',
        label: '',
        lanes: sekaiLanes(12, i => String(i + 1)),
        orientation: 'vertical',
        notes: sortNotes(notes),
        measures: [...Array(Math.floor(lastBeat / 4) + 2).keys()].map(i => i * 4),
        ranges: [],
        markers: events.filter(e => e.beat > 0).map(e => ({ beat: e.beat, label: `BPM ${Math.round(e.bpm * 100) / 100}` })),
    };
    return {
        format: 'USC',
        title: '',
        artist: '',
        meta: [['offset', String(num(usc.offset, 0))], ['version', String(root.version ?? '')]].filter(([, v]) => v !== '') as [string, string][],
        bpms: events,
        stops: [],
        charts: [chart],
    };
}
