/**
 * Taiko no Tatsujin simulators' `.tja` (Taiko-san Jiro and its descendants).
 *
 * `KEY:value` header lines (TITLE, BPM, OFFSET, then per course COURSE, LEVEL, BALLOON) and
 * chart bodies between `#START` and `#END`. A body line is note digits that run until a `,`
 * closes the measure: 1 don, 2 ka, 3 big don, 4 big ka, 5 drumroll, 6 big drumroll,
 * 7 balloon, 8 end of a roll or balloon, 9 kusudama. `#BPMCHANGE`, `#SCROLL`, `#MEASURE a/b`,
 * `#GOGOSTART` / `#GOGOEND`, `#DELAY` and `#BARLINEOFF` are commands. Only the normal
 * branch of a `#BRANCHSTART` is read.
 * https://github.com/KatieFrogs/tja-tools/blob/main/README.md
 */

import {
    ChartError, MAX_NOTES,
    type BeatRange, type BpmEvent, type Marker, type RhythmChart, type RhythmNote, type RhythmSong, type StopEvent,
} from './rhythm';
import { splitLines } from './text';

const NOTE_TYPES: Record<string, RhythmNote['type']> = {
    '1': 'don', '2': 'ka', '3': 'bigDon', '4': 'bigKa', '5': 'drumroll', '6': 'bigDrumroll', '7': 'balloon', '9': 'balloon',
};

interface Course { name: string; level: string; balloons: number[] }

function readBody(
    lines: string[],
    from: number,
    course: Course,
    initialBpm: number,
): { chart: RhythmChart; next: number; bpms: BpmEvent[]; stops: StopEvent[] } {
    const notes: RhythmNote[] = [];
    const measures: number[] = [];
    const ranges: BeatRange[] = [];
    const markers: Marker[] = [];
    const bpms: BpmEvent[] = [{ beat: 0, bpm: initialBpm }];
    const stops: StopEvent[] = [];
    let beat = 0;
    let measureBeats = 4;
    let pending = '';
    let balloonIndex = 0;
    let openRoll: RhythmNote | undefined;
    let gogoFrom: number | null = null;
    // 0: outside a branch, 1: the branch being kept (#N or the lines before any #N), 2: skipped.
    let branch: 0 | 1 | 2 = 0;
    let barline = true;
    let i = from;
    for (; i < lines.length; i++) {
        const line = lines[i].replace(/\/\/.*$/, '').trim();
        if (!line) continue;
        if (line.startsWith('#')) {
            const m = /^#([A-Za-z]+)\s*(.*)$/.exec(line);
            if (!m) continue;
            const cmd = m[1].toUpperCase();
            const arg = m[2].trim();
            if (cmd === 'END') break;
            if (cmd === 'BRANCHSTART') branch = 1;
            else if (cmd === 'BRANCHEND') branch = 0;
            else if (cmd === 'N') branch = 1;
            else if (cmd === 'E' || cmd === 'M') branch = 2;
            else if (branch === 2) continue;
            else if (cmd === 'BPMCHANGE') {
                const v = parseFloat(arg);
                if (v > 0) {
                    bpms.push({ beat, bpm: v });
                    markers.push({ beat, label: `BPM ${v}` });
                }
            } else if (cmd === 'SCROLL') markers.push({ beat, label: `×${arg}` });
            else if (cmd === 'MEASURE') {
                const [a, b] = arg.split('/').map(Number);
                if (a > 0 && b > 0) measureBeats = (4 * a) / b;
            } else if (cmd === 'GOGOSTART') gogoFrom = beat;
            else if (cmd === 'GOGOEND') {
                if (gogoFrom !== null) ranges.push({ from: gogoFrom, to: beat });
                gogoFrom = null;
            } else if (cmd === 'DELAY') {
                const v = parseFloat(arg);
                if (Number.isFinite(v) && v !== 0) stops.push({ beat, sec: v });
            } else if (cmd === 'BARLINEOFF') barline = false;
            else if (cmd === 'BARLINEON') barline = true;
            continue;
        }
        if (branch === 2) continue;
        // Note digits; the measure ends at the first comma.
        const comma = line.indexOf(',');
        pending += comma >= 0 ? line.slice(0, comma) : line;
        if (comma < 0) continue;
        const digits = pending.replace(/[^0-9]/g, '');
        pending = '';
        if (barline) measures.push(beat);
        const n = digits.length;
        for (let k = 0; k < n; k++) {
            const d = digits[k];
            const at = beat + (k / n) * measureBeats;
            if (d === '8') {
                if (openRoll) { openRoll.endBeat = at; openRoll = undefined; }
                continue;
            }
            const type = NOTE_TYPES[d];
            if (!type || notes.length >= MAX_NOTES) continue;
            const note: RhythmNote = { beat: at, lane: 0, width: 1, type };
            if (type === 'drumroll' || type === 'bigDrumroll' || type === 'balloon') {
                note.endBeat = at;
                openRoll = note;
                if (type === 'balloon') note.hits = course.balloons[balloonIndex++];
            }
            notes.push(note);
        }
        beat += measureBeats;
    }
    if (gogoFrom !== null) ranges.push({ from: gogoFrom, to: beat });
    return {
        chart: {
            id: '',
            label: '',
            lanes: [{ label: '', color: '' }],
            orientation: 'horizontal',
            notes,
            measures,
            ranges,
            markers,
        },
        next: i,
        bpms,
        stops,
    };
}

export function parseTja(text: string): RhythmSong {
    const lines = splitLines(text);
    const head = new Map<string, string>();
    const meta: [string, string][] = [];
    const charts: RhythmChart[] = [];
    let course: Course = { name: 'Oni', level: '', balloons: [] };
    let firstBpms: BpmEvent[] | null = null;
    let firstStops: StopEvent[] = [];
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (/^#START\b/i.test(line)) {
            const initial = parseFloat(head.get('BPM') ?? '') || 120;
            // `#START P2` repeats the chart of player 2: skip the copy.
            const second = /^#START\s+P2/i.test(line);
            const body = readBody(lines, i + 1, course, initial);
            i = body.next;
            if (second) continue;
            body.chart.id = String(charts.length);
            body.chart.label = [course.name, course.level && `★${course.level}`].filter(Boolean).join(' ');
            body.chart.bpms = body.bpms;
            body.chart.stops = body.stops;
            charts.push(body.chart);
            if (!firstBpms) { firstBpms = body.bpms; firstStops = body.stops; }
            continue;
        }
        const kv = /^([A-Za-z0-9_]+)\s*:\s*(.*)$/.exec(line);
        if (!kv) continue;
        const key = kv[1].toUpperCase();
        const value = kv[2].trim();
        if (key === 'COURSE') {
            const names: Record<string, string> = { '0': 'Easy', '1': 'Normal', '2': 'Hard', '3': 'Oni', '4': 'Ura' };
            course = { name: names[value] ?? value, level: '', balloons: [] };
        } else if (key === 'LEVEL') course.level = value;
        else if (key === 'BALLOON') course.balloons = value.split(',').map(s => parseInt(s, 10)).filter(Number.isFinite);
        else if (!head.has(key)) {
            head.set(key, value);
            meta.push([key, value]);
        }
    }
    if (charts.length === 0) throw new ChartError('no charts');
    return {
        format: 'TJA',
        title: head.get('TITLE') ?? '',
        artist: head.get('SUBTITLE')?.replace(/^--/, '') ?? '',
        meta: meta.filter(([k]) => !['BALLOON', 'SCOREINIT', 'SCOREDIFF', 'LEVEL'].includes(k)),
        bpms: firstBpms ?? [{ beat: 0, bpm: 120 }],
        stops: firstStops,
        charts,
    };
}
