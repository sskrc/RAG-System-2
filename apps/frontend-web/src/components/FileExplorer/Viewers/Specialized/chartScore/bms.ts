/**
 * BMS / BME / BML / PMS and bmson.
 *
 * BMS is a text format: `#TITLE x` header lines and `#mmmcc:data` lines, where
 * `mmm` is the measure, `cc` the channel and `data` a string of two-character
 * base-36 objects spread evenly over the measure. Channels 11-19 and 21-29 are
 * the visible notes of player 1 and 2 (16 is the scratch), 51-69 are long
 * notes, D1-E9 mines, 03 / 08 the BPM, 09 a stop, 02 the measure's length.
 * bmson is the JSON successor, with positions in pulses (`resolution` per
 * quarter note). Sound objects, BGA and BGM are not drawn.
 * https://hitkey.nekokan.dyndns.info/cmds.htm  https://bmson-spec.readthedocs.io/
 */

import { LANE_KEY_A, LANE_KEY_B, LANE_POP, LANE_SCRATCH } from './palette';
import {
    ChartError, MAX_NOTES, measureStarts, sortNotes,
    type BpmEvent, type LaneSpec, type RhythmChart, type RhythmNote, type RhythmSong, type StopEvent,
} from './rhythm';
import { splitLines } from './text';

/** Lane 0 is the player-1 scratch, 1-7 its keys, 8-14 the player-2 keys, 15 its scratch. */
function keyboardLane(lane: number): LaneSpec {
    if (lane === 0 || lane === 15) return { label: 'SC', color: LANE_SCRATCH };
    const key = lane > 7 ? lane - 7 : lane;
    return { label: String(key), color: key % 2 === 1 ? LANE_KEY_A : LANE_KEY_B };
}

const popLane = (lane: number): LaneSpec => ({ label: String(lane + 1), color: LANE_POP[lane % 5] });

/** Keep only the lanes some note uses, so a 5-key chart is not drawn with two empty columns. */
function compact(notes: RhythmNote[], specOf: (lane: number) => LaneSpec, keepAll: boolean, count: number): { lanes: LaneSpec[]; notes: RhythmNote[] } {
    const used = new Set<number>(notes.map(n => n.lane));
    const order = [...Array(count).keys()].filter(l => keepAll || used.has(l));
    const index = new Map(order.map((l, i) => [l, i]));
    return {
        lanes: order.map(specOf),
        notes: notes.map(n => ({ ...n, lane: index.get(n.lane) ?? 0 })),
    };
}

function bpmAt(beat: number, bpms: BpmEvent[]): number {
    let bpm = bpms.find(b => b.beat <= 0)?.bpm ?? 130;
    for (const e of [...bpms].sort((a, b) => a.beat - b.beat)) {
        if (e.beat > beat) break;
        if (e.beat > 0 || bpms.length === 1) bpm = e.bpm;
    }
    return bpm > 0 ? bpm : 130;
}

interface Entry { measure: number; channel: string; data: string }

function laneOfBms(channel: string, pms: boolean): number | null {
    const side = channel[0];
    const d = channel[1];
    if (!/[1-9]/.test(d)) return null;
    const n = Number(d);
    if (pms) {
        if (side === '1' || side === '5' || side === 'D') return n <= 5 ? n - 1 : null;
        if (side === '2' || side === '6' || side === 'E') return n >= 2 && n <= 5 ? n + 3 : null;
        return null;
    }
    const p1 = side === '1' || side === '5' || side === 'D';
    if (n === 6) return p1 ? 0 : 15;
    if (n === 7) return null;
    const key = n >= 8 ? n - 2 : n;
    return p1 ? key : key + 7;
}

export function parseBms(text: string, extension: string, roll = 1): RhythmSong {
    const pms = extension === 'pms';
    const header = new Map<string, string>();
    const bpmDefs = new Map<string, number>();
    const stopDefs = new Map<string, number>();
    const entries: Entry[] = [];
    const lengths = new Map<number, number>();
    // `#RANDOM n` rolls a number 1..n and `#IF k` keeps its lines when the roll is k. `roll` stands in for
    // the dice (wrapped into 1..n); blocks may nest, so the branches are a stack.
    let active = true;
    let rolled = 1;
    let randomMax = 0;
    const branches: { hit: boolean; taken: boolean }[] = [];
    const recompute = () => { active = branches.every(b => b.hit); };
    for (const raw of splitLines(text)) {
        const line = raw.trim();
        if (!line.startsWith('#')) continue;
        const data = /^#(\d{3})([0-9A-Za-z]{2}):(.*)$/.exec(line);
        if (data) {
            if (!active) continue;
            const measure = Number(data[1]);
            const channel = data[2].toUpperCase();
            if (channel === '02') {
                const v = parseFloat(data[3]);
                if (v > 0) lengths.set(measure, v);
            } else if (entries.length < 400_000) {
                entries.push({ measure, channel, data: data[3].trim() });
            }
            continue;
        }
        const head = /^#([A-Za-z][A-Za-z0-9_]*)(?:\s+(.*))?$/.exec(line);
        if (!head) continue;
        const name = head[1].toUpperCase();
        const value = (head[2] ?? '').trim();
        if (name === 'RANDOM' || name === 'SETRANDOM') {
            const n = Math.floor(Number(value));
            if (n >= 1) {
                if (name === 'RANDOM') {
                    randomMax = Math.max(randomMax, n);
                    rolled = ((Math.max(1, Math.floor(roll)) - 1) % n) + 1;
                } else rolled = n;
            }
            continue;
        }
        if (name === 'IF') {
            const hit = Number(value) === rolled;
            branches.push({ hit, taken: hit });
            recompute();
            continue;
        }
        if (name === 'ELSEIF' || name === 'ELSE') {
            const top = branches[branches.length - 1];
            if (top) {
                top.hit = !top.taken && (name === 'ELSE' || Number(value) === rolled);
                if (top.hit) top.taken = true;
                recompute();
            }
            continue;
        }
        if (name === 'ENDIF') { branches.pop(); recompute(); continue; }
        if (name === 'ENDRANDOM') { branches.length = 0; recompute(); continue; }
        if (!active) continue;
        const bpmDef = /^BPM([0-9A-Z]{2})$/.exec(name);
        const stopDef = /^STOP([0-9A-Z]{2})$/.exec(name);
        if (bpmDef) bpmDefs.set(bpmDef[1], parseFloat(value));
        else if (stopDef) stopDefs.set(stopDef[1], parseFloat(value));
        else if (!header.has(name)) {
            header.set(name, value);
        }
    }
    if (entries.length === 0) throw new ChartError('no data lines');

    const lastMeasure = entries.reduce((m, e) => Math.max(m, e.measure), 0);
    const lengthOf = (i: number) => 4 * (lengths.get(i) ?? 1);
    const starts: number[] = [];
    let beat = 0;
    for (let m = 0; m <= lastMeasure + 1; m++) {
        starts.push(beat);
        beat += lengthOf(m);
    }

    const initial = parseFloat(header.get('BPM') ?? '') || 130;
    const bpms: BpmEvent[] = [{ beat: 0, bpm: initial }];
    const stopBeats: { beat: number; beats: number }[] = [];
    const normal: RhythmNote[] = [];
    const longRaw = new Map<number, number[]>();
    const mines: RhythmNote[] = [];
    const lnobj = header.get('LNOBJ')?.toUpperCase();
    const lastOnLane = new Map<number, RhythmNote>();

    const sorted = [...entries].sort((a, b) => a.measure - b.measure);
    for (const e of sorted) {
        const n = Math.floor(e.data.length / 2);
        if (n === 0) continue;
        const base = starts[e.measure];
        const len = lengthOf(e.measure);
        for (let i = 0; i < n; i++) {
            const id = e.data.slice(i * 2, i * 2 + 2).toUpperCase();
            if (id === '00') continue;
            const at = base + (i / n) * len;
            const ch = e.channel;
            if (ch === '03') {
                const v = parseInt(id, 16);
                if (v > 0) bpms.push({ beat: at, bpm: v });
            } else if (ch === '08') {
                const v = bpmDefs.get(id);
                if (v && v > 0) bpms.push({ beat: at, bpm: v });
            } else if (ch === '09') {
                const v = stopDefs.get(id);
                if (v && v > 0) stopBeats.push({ beat: at, beats: v / 48 });
            } else if (/^[12][1-9]$/.test(ch)) {
                const lane = laneOfBms(ch, pms);
                if (lane === null || normal.length >= MAX_NOTES) continue;
                if (lnobj && id === lnobj) {
                    const head = lastOnLane.get(lane);
                    if (head) { head.type = 'hold'; head.endBeat = at; lastOnLane.delete(lane); }
                    continue;
                }
                const note: RhythmNote = { beat: at, lane, width: 1, type: 'tap' };
                normal.push(note);
                lastOnLane.set(lane, note);
            } else if (/^[56][1-9]$/.test(ch)) {
                const lane = laneOfBms(ch, pms);
                if (lane === null) continue;
                const list = longRaw.get(lane) ?? [];
                list.push(at);
                longRaw.set(lane, list);
            } else if (/^[DE][1-9]$/.test(ch) && mines.length < 50_000) {
                const lane = laneOfBms(ch, pms);
                if (lane !== null) mines.push({ beat: at, lane, width: 1, type: 'mine' });
            }
        }
    }
    for (const [lane, times] of longRaw) {
        times.sort((a, b) => a - b);
        for (let i = 0; i + 1 < times.length; i += 2) {
            normal.push({ beat: times[i], lane, width: 1, type: 'hold', endBeat: times[i + 1] });
        }
        if (times.length % 2 === 1) normal.push({ beat: times[times.length - 1], lane, width: 1, type: 'tap' });
    }

    const sortedBpms = bpms.sort((a, b) => a.beat - b.beat);
    // A change written at the very start replaces the header's value.
    const startEvent = sortedBpms.filter(b => b.beat === 0).pop();
    const eventBpms = [startEvent ?? sortedBpms[0], ...sortedBpms.filter(b => b.beat > 0)];
    const stops: StopEvent[] = stopBeats.map(s => ({ beat: s.beat, sec: (s.beats * 60) / bpmAt(s.beat, eventBpms) }));
    const all = sortNotes([...normal, ...mines]);
    const { lanes, notes } = pms
        ? compact(all, popLane, true, 9)
        : compact(all, keyboardLane, false, 16);

    const chart: RhythmChart = {
        id: 'main',
        label: [header.get('PLAYLEVEL') ? `Lv ${header.get('PLAYLEVEL')}` : '', pms ? '9K' : `${lanes.length > 9 ? 'DP' : 'SP'}`].filter(Boolean).join(' '),
        lanes,
        orientation: 'vertical',
        notes,
        measures: starts.slice(0, lastMeasure + 1),
        ranges: [],
        markers: eventBpms.filter(b => b.beat > 0).map(b => ({ beat: b.beat, label: `BPM ${Math.round(b.bpm * 100) / 100}` })),
    };
    const title = [header.get('TITLE'), header.get('SUBTITLE')].filter(Boolean).join(' ');
    const shown = ['TITLE', 'SUBTITLE', 'ARTIST', 'SUBARTIST', 'GENRE', 'BPM', 'PLAYER', 'PLAYLEVEL', 'DIFFICULTY', 'RANK', 'TOTAL', 'LNTYPE', 'LNOBJ', 'STAGEFILE', 'COMMENT'];
    const meta: [string, string][] = [
        ...shown.filter(k => header.has(k) && header.get(k)).map(k => [k, header.get(k) as string] as [string, string]),
        ['measures', String(lastMeasure + 1)],
    ];
    return {
        format: pms ? 'PMS' : extension.toUpperCase(),
        title,
        artist: header.get('ARTIST') ?? '',
        meta,
        bpms: eventBpms,
        stops,
        charts: [chart],
        randomMax: randomMax || undefined,
    };
}

// ───────────────────────── bmson ─────────────────────────

interface BmsonNote { x?: number; y?: number; l?: number }

const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

function bmsonLane(x: number, mode: string): number | null {
    if (x <= 0) return null;
    if (mode.startsWith('popn')) return x - 1;
    const m = /^beat-(\d+)k/.exec(mode);
    if (!m) return x - 1;
    const side = m[1] === '5' || m[1] === '10' ? 6 : 8;
    const s = Math.floor((x - 1) / side);
    const pos = ((x - 1) % side) + 1;
    if (s > 1) return null;
    const scratch = pos === side;
    if (s === 0) return scratch ? 0 : pos;
    return scratch ? 15 : pos + 7;
}

export function parseBmson(text: string): RhythmSong {
    let json: unknown;
    try {
        json = JSON.parse(text);
    } catch {
        throw new ChartError('not JSON');
    }
    if (!json || typeof json !== 'object') throw new ChartError('not an object');
    const doc = json as Record<string, unknown>;
    const info = (doc.info && typeof doc.info === 'object' ? doc.info : {}) as Record<string, unknown>;
    const res = Math.max(1, num(info.resolution, 240));
    const mode = typeof info.mode_hint === 'string' ? info.mode_hint : 'beat-7k';
    const initial = num(info.init_bpm, 130);

    const bpms: BpmEvent[] = [{ beat: 0, bpm: initial }];
    if (Array.isArray(doc.bpm_events)) {
        for (const e of doc.bpm_events as { y?: number; bpm?: number }[]) {
            const bpm = num(e?.bpm, 0);
            if (bpm > 0) bpms.push({ beat: num(e.y, 0) / res, bpm });
        }
    }
    bpms.sort((a, b) => a.beat - b.beat);
    const stops: StopEvent[] = [];
    if (Array.isArray(doc.stop_events)) {
        for (const e of doc.stop_events as { y?: number; duration?: number }[]) {
            const beat = num(e?.y, 0) / res;
            stops.push({ beat, sec: ((num(e.duration, 0) / res) * 60) / bpmAt(beat, bpms) });
        }
    }
    const raw: RhythmNote[] = [];
    if (Array.isArray(doc.sound_channels)) {
        for (const ch of doc.sound_channels as { notes?: BmsonNote[] }[]) {
            if (!Array.isArray(ch?.notes)) continue;
            for (const n of ch.notes) {
                const lane = bmsonLane(num(n?.x, 0), mode);
                if (lane === null || raw.length >= MAX_NOTES) continue;
                const beat = num(n.y, 0) / res;
                const l = num(n.l, 0);
                raw.push(l > 0
                    ? { beat, lane, width: 1, type: 'hold', endBeat: beat + l / res }
                    : { beat, lane, width: 1, type: 'tap' });
            }
        }
    }
    if (raw.length === 0) throw new ChartError('no notes');
    sortNotes(raw);
    const pop = mode.startsWith('popn');
    const { lanes, notes } = pop || !/^beat-/.test(mode)
        ? compact(raw, l => (pop ? popLane(l) : { label: String(l + 1), color: LANE_KEY_A }), false, 32)
        : compact(raw, keyboardLane, false, 16);
    const lastBeat = raw.reduce((m, n) => Math.max(m, n.endBeat ?? n.beat), 0);
    let measures: number[] = [];
    if (Array.isArray(doc.lines)) {
        measures = (doc.lines as { y?: number }[]).map(l => num(l?.y, 0) / res).filter(b => b >= 0).sort((a, b) => a - b);
    }
    if (measures.length === 0) measures = measureStarts(() => 4, lastBeat);
    const title = [info.title, info.subtitle].filter(s => typeof s === 'string' && s).join(' ');
    const fields = ['title', 'subtitle', 'artist', 'subartists', 'genre', 'mode_hint', 'chart_name', 'level', 'init_bpm', 'judge_rank', 'total', 'resolution'];
    const meta = fields
        .filter(k => info[k] !== undefined && info[k] !== '' && !(Array.isArray(info[k]) && (info[k] as unknown[]).length === 0))
        .map(k => [k, Array.isArray(info[k]) ? (info[k] as unknown[]).join(', ') : String(info[k])] as [string, string]);
    const chart: RhythmChart = {
        id: 'main',
        label: [typeof info.chart_name === 'string' ? info.chart_name : '', info.level !== undefined ? `Lv ${String(info.level)}` : '', mode].filter(Boolean).join(' '),
        lanes,
        orientation: 'vertical',
        notes,
        measures,
        ranges: [],
        markers: bpms.filter(b => b.beat > 0).map(b => ({ beat: b.beat, label: `BPM ${Math.round(b.bpm * 100) / 100}` })),
    };
    return { format: 'bmson', title, artist: typeof info.artist === 'string' ? info.artist : '', meta, bpms, stops, charts: [chart] };
}
