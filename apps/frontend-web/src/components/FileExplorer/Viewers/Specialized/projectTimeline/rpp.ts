import { MAX_CLIPS, dominantKind, emptyModel, newTrack, num, type ClipKind, type MidiNote, type ProjectModel, type TimelineClip, type TimelineTrack } from './model';

// REAPER project: a plain-text tree. `<NAME args` opens a block, a lone `>`
// closes it, anything between is a `KEY value ...` line. Item positions and
// lengths are already seconds.

interface RppNode {
    name: string;
    args: string[];
    lines: string[][];
    children: RppNode[];
}

function tokenize(line: string): string[] {
    const out: string[] = [];
    let i = 0;
    while (i < line.length) {
        const c = line[i];
        if (c === ' ' || c === '\t') {
            i++;
        } else if (c === '"' || c === "'" || c === '`') {
            const e = line.indexOf(c, i + 1);
            const end = e < 0 ? line.length : e;
            out.push(line.slice(i + 1, end));
            i = end + 1;
        } else {
            let j = i;
            while (j < line.length && line[j] !== ' ' && line[j] !== '\t') j++;
            out.push(line.slice(i, j));
            i = j;
        }
    }
    return out;
}

function parseTree(text: string): RppNode {
    const root: RppNode = { name: '#root', args: [], lines: [], children: [] };
    const stack: RppNode[] = [root];
    let nodes = 0;
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line) continue;
        const top = stack[stack.length - 1];
        if (line[0] === '<') {
            if (++nodes > 400000 || stack.length > 100) throw new Error('RPP: too large');
            const toks = tokenize(line.slice(1));
            const node: RppNode = { name: toks[0] ?? '', args: toks.slice(1), lines: [], children: [] };
            top.children.push(node);
            stack.push(node);
        } else if (line === '>') {
            if (stack.length > 1) stack.pop();
        } else top.lines.push(tokenize(line));
    }
    const first = root.children[0];
    if (!first) throw new Error('RPP: no REAPER_PROJECT block');
    return first;
}

const line = (n: RppNode, key: string): string[] | undefined => n.lines.find((l) => l[0] === key);
const kidsOf = (n: RppNode, name: string) => n.children.filter((c) => c.name === name);

function midiNotes(src: RppNode, secPerQn: number): MidiNote[] {
    const has = line(src, 'HASDATA');
    const ppq = num(has?.[2], 960) || 960;
    const notes: MidiNote[] = [];
    const open = new Map<number, { t: number; v: number }>();
    let tick = 0;
    for (const l of src.lines) {
        if (l[0] !== 'E' && l[0] !== 'e' && l[0] !== 'X' && l[0] !== 'x') continue;
        tick += Number.parseInt(l[1], 10) || 0;
        const status = Number.parseInt(l[2], 16);
        const key = Number.parseInt(l[3], 16);
        const vel = Number.parseInt(l[4], 16);
        const kind = status & 0xf0;
        const slot = (status & 0x0f) * 128 + key;
        if (kind === 0x90 && vel > 0) open.set(slot, { t: tick, v: vel });
        else if (kind === 0x80 || (kind === 0x90 && vel === 0)) {
            const o = open.get(slot);
            if (o) {
                open.delete(slot);
                if (notes.length < 20000) notes.push({ start: (o.t / ppq) * secPerQn, length: ((tick - o.t) / ppq) * secPerQn, key, velocity: o.v });
            }
        }
    }
    return notes;
}

const AUDIO_SRC = new Set(['WAVE', 'MP3', 'FLAC', 'OGG', 'VORBIS', 'OPUS', 'AIFF', 'WAVPACK', 'SECTION']);

function itemOf(it: RppNode, secPerQn: number): TimelineClip {
    const src = it.children.find((c) => /^(SOURCE|SOURCE\d*)$/.test(c.name)) ?? it.children.find((c) => c.name === 'SOURCE');
    const type = src?.args[0] ?? '';
    const kind: ClipKind = type === 'MIDI' || type === 'MIDIPOOL' ? 'midi' : type === 'VIDEO' ? 'video' : AUDIO_SRC.has(type) ? 'audio' : type === 'EMPTY' || type === 'RPP_PROJECT' ? 'other' : 'audio';
    const file = src ? line(src, 'FILE')?.[1] ?? '' : '';
    const takes = kidsOf(it, 'SOURCE').length;
    const name = line(it, 'NAME')?.[1] || (file ? file.split(/[\\/]/).pop() ?? '' : '') || type || 'Item';
    const details: [string, string][] = [['Source type', type]];
    if (file) details.push(['File', file]);
    if (line(it, 'SOFFS')) details.push(['Source offset', `${num(line(it, 'SOFFS')?.[1]).toFixed(3)} s`]);
    if (line(it, 'MUTE')?.[1] === '1') details.push(['Muted', 'yes']);
    if (line(it, 'LOOP')?.[1] === '1') details.push(['Looped', 'yes']);
    if (takes > 1) details.push(['Takes', String(takes)]);
    const clip: TimelineClip = { start: num(line(it, 'POSITION')?.[1]), length: num(line(it, 'LENGTH')?.[1]), name, kind, details: details.filter(([, v]) => v) };
    if (kind === 'midi' && src) clip.notes = midiNotes(src, secPerQn);
    return clip;
}

function fxNames(track: RppNode): string[] {
    const out: string[] = [];
    for (const chain of kidsOf(track, 'FXCHAIN')) {
        for (const fx of chain.children) {
            if (/^(VST|VST3|JS|AU|CLAP|DX|LV2|VIDEO_EFFECT)$/.test(fx.name)) out.push(fx.args[0] ?? fx.name);
        }
    }
    return out;
}

export function parseRpp(text: string): ProjectModel {
    const root = parseTree(text);
    const model = emptyModel('REAPER project', text);
    const tempo = line(root, 'TEMPO');
    const bpm = num(tempo?.[1], 120) || 120;
    const secPerQn = 60 / bpm;
    const tracks: TimelineTrack[] = [];
    const media = new Set<string>();
    let count = 0;
    for (const t of kidsOf(root, 'TRACK')) {
        const folder = line(t, 'ISBUS');
        const tr = newTrack(line(t, 'NAME')?.[1] || `Track ${tracks.length + 1}`, 'audio');
        if (folder?.[1] === '1') tr.details.push(['Folder', 'folder start']);
        tr.devices = fxNames(t);
        for (const it of kidsOf(t, 'ITEM')) {
            const c = itemOf(it, secPerQn);
            const file = c.details.find(([k]) => k === 'File')?.[1];
            if (file) media.add(file);
            if (count++ < MAX_CLIPS) tr.clips.push(c);
        }
        tr.clips.sort((a, b) => a.start - b.start);
        tr.kind = dominantKind(tr.clips, 'audio');
        tracks.push(tr);
    }
    const markers = root.lines.filter((l) => l[0] === 'MARKER').map((l) => ({ time: num(l[2]), name: l[3] || `Marker ${l[1]}` }));
    model.timelines.push({ name: 'Project', tracks, markers, offset: 0, meta: [] });
    const masterFx = fxNames({ name: '', args: [], lines: [], children: kidsOf(root, 'MASTERFXLIST').map((c) => ({ ...c, name: 'FXCHAIN' })) });
    model.tables.push({ title: 'FX chains', columns: ['Track', 'FX'], rows: [...tracks.filter((t) => t.devices.length).map((t) => [t.name, t.devices.join(' > ')]), ...(masterFx.length ? [['Master', masterFx.join(' > ')]] : [])] });
    model.media = [...media];
    model.meta.push(['REAPER version', root.args[1] ?? ''], ['Tempo', `${bpm} bpm ${tempo?.[2] ?? 4}/${tempo?.[3] ?? 4}`], ['Sample rate', line(root, 'SAMPLERATE')?.[1] ?? ''], ['Tracks', String(tracks.length)]);
    return model;
}
