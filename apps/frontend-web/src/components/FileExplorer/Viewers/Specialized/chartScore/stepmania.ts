/**
 * StepMania `.sm` and `.ssc` (also what ITG and Pump simfiles use).
 *
 * `#TAG:value;` pairs. `.sm` writes each chart as one `#NOTES:type:desc:diff:meter:radar:data;`
 * tag; `.ssc` as `#NOTEDATA:;` followed by `#STEPSTYPE` `#DESCRIPTION` `#DIFFICULTY` `#METER`
 * `#NOTES` (and may carry its own `#BPMS` / `#STOPS`). `data` is measures separated by `,`, each a
 * list of rows of one character per column: 1 tap, 2 hold head, 3 hold / roll tail, 4 roll head,
 * M mine, L lift. A measure of n rows puts row i at beat 4 * (measure + i / n).
 * https://github.com/stepmania/stepmania/wiki/sm
 */

import { LANE_ARROWS } from './palette';
import {
    ChartError, MAX_NOTES, sortNotes,
    type BpmEvent, type RhythmChart, type RhythmNote, type RhythmSong, type StopEvent,
} from './rhythm';

type Tag = [string, string];

function readTags(text: string): Tag[] {
    const clean = text.replace(/\/\/[^\n\r]*/g, '');
    const tags: Tag[] = [];
    const re = /#([A-Za-z0-9_]+)\s*:([^;]*);/g;
    for (let m = re.exec(clean); m; m = re.exec(clean)) tags.push([m[1].toUpperCase(), m[2]]);
    return tags;
}

function pairs(value: string): [number, number][] {
    const out: [number, number][] = [];
    for (const part of value.split(',')) {
        const [a, b] = part.split('=');
        const x = parseFloat(a);
        const y = parseFloat(b);
        if (Number.isFinite(x) && Number.isFinite(y)) out.push([x, y]);
    }
    return out;
}

const bpmList = (value: string): BpmEvent[] => pairs(value).filter(([, bpm]) => bpm > 0).map(([beat, bpm]) => ({ beat, bpm })).sort((a, b) => a.beat - b.beat);
const stopList = (value: string): StopEvent[] => pairs(value).map(([beat, sec]) => ({ beat, sec }));

const ARROWS = ['←', '↓', '↑', '→'];

function parseNoteData(data: string, id: string, label: string): RhythmChart {
    const measures = data.replace(/\/\/[^\n\r]*/g, '').split(',');
    const notes: RhythmNote[] = [];
    const open: (RhythmNote | undefined)[] = [];
    let columns = 0;
    measures.forEach((block, m) => {
        const rows = block.split(/\r\n|\r|\n/).map(r => r.trim()).filter(Boolean);
        rows.forEach((row, i) => {
            columns = Math.max(columns, row.length);
            const beat = 4 * (m + i / rows.length);
            for (let c = 0; c < row.length; c++) {
                const ch = row[c];
                if (ch === '0' || notes.length >= MAX_NOTES) continue;
                if (ch === '1' || ch === 'L') notes.push({ beat, lane: c, width: 1, type: 'tap' });
                else if (ch === '2' || ch === '4') {
                    const note: RhythmNote = { beat, lane: c, width: 1, type: ch === '2' ? 'hold' : 'roll', endBeat: beat };
                    notes.push(note);
                    open[c] = note;
                } else if (ch === '3') {
                    const head = open[c];
                    if (head) { head.endBeat = beat; open[c] = undefined; }
                } else if (ch === 'M') notes.push({ beat, lane: c, width: 1, type: 'mine' });
            }
        });
    });
    return {
        id,
        label,
        lanes: [...Array(Math.max(columns, 1)).keys()].map(i => ({
            label: columns === 4 ? ARROWS[i] : String(i + 1),
            color: LANE_ARROWS[i % LANE_ARROWS.length],
        })),
        orientation: 'vertical',
        notes: sortNotes(notes),
        measures: [...Array(measures.length).keys()].map(i => i * 4),
        ranges: [],
        markers: [],
    };
}

export function parseStepmania(text: string): RhythmSong {
    const tags = readTags(text);
    const head = new Map<string, string>();
    const charts: RhythmChart[] = [];
    let bpms: BpmEvent[] = [];
    let stops: StopEvent[] = [];
    // `.ssc`: the tags of the chart being read.
    let cur: { type: string; desc: string; diff: string; meter: string; bpms?: BpmEvent[]; stops?: StopEvent[] } | null = null;
    const finish = (data: string) => {
        if (!cur) return;
        const label = [cur.type, cur.diff, cur.meter && `Lv ${cur.meter}`, cur.desc].filter(Boolean).join(' ');
        const chart = parseNoteData(data, String(charts.length), label);
        chart.bpms = cur.bpms;
        chart.stops = cur.stops;
        charts.push(chart);
        cur = null;
    };
    for (const [name, value] of tags) {
        if (name === 'NOTEDATA') cur = { type: '', desc: '', diff: '', meter: '' };
        else if (cur && name === 'STEPSTYPE') cur.type = value.trim();
        else if (cur && name === 'DESCRIPTION') cur.desc = value.trim();
        else if (cur && name === 'DIFFICULTY') cur.diff = value.trim();
        else if (cur && name === 'METER') cur.meter = value.trim();
        else if (cur && name === 'BPMS') cur.bpms = bpmList(value);
        else if (cur && name === 'STOPS') cur.stops = stopList(value);
        else if (cur && name === 'NOTES') finish(value);
        else if (name === 'NOTES') {
            const parts = value.split(':');
            if (parts.length >= 6) {
                cur = { type: parts[0].trim(), desc: parts[1].trim(), diff: parts[2].trim(), meter: parts[3].trim() };
                finish(parts.slice(5).join(':'));
            }
        } else if (!cur) {
            if (name === 'BPMS') bpms = bpmList(value);
            else if (name === 'STOPS' || name === 'DELAYS') stops = [...stops, ...stopList(value)];
            else if (!head.has(name)) head.set(name, value.trim());
        }
    }
    if (charts.length === 0) throw new ChartError('no charts');
    if (bpms.length === 0) bpms = [{ beat: 0, bpm: 120 }];
    const shown = ['TITLE', 'SUBTITLE', 'ARTIST', 'CREDIT', 'GENRE', 'MUSIC', 'OFFSET', 'SAMPLESTART', 'DISPLAYBPM', 'VERSION'];
    return {
        format: 'StepMania',
        title: [head.get('TITLE'), head.get('SUBTITLE')].filter(Boolean).join(' '),
        artist: head.get('ARTIST') ?? '',
        meta: shown.filter(k => head.get(k)).map(k => [k, head.get(k) as string] as [string, string]),
        bpms,
        stops,
        charts,
    };
}
