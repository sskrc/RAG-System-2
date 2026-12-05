// FL Studio project (.flp): a header, then one stream of events. An event is an
// id byte and its data; the id says how long the data is (0..63 one byte,
// 64..127 two, 128..191 four, 192.. a length in 7-bit groups, then that many
// bytes). The layout of the events is PyFLP's documentation
// (https://pyflp.rtfd.io/en/latest/architecture/events.html).
//
// What is drawn: the playlist (arrangement) with its pattern and audio clips on
// the tracks, the notes of each pattern, and the channel and pattern tables.
// Tempo changes made by automation are not followed: one tempo for the project.

import { capSource, emptyModel, newTrack, type MidiNote, type ProjectModel, type TimelineClip } from './model';

const E = {
    ChannelType: 21,
    NewChan: 64,
    NewPat: 65,
    Tempo: 66,
    FineTempo: 156,
    PatName: 193,
    Title: 194,
    Comment: 195,
    SampleFile: 196,
    Version: 199,
    DefPlugin: 201,
    ChannelName: 203,
    Genre: 206,
    Author: 207,
    PatNotes: 224,
    Playlist: 233,
    TrackInfo: 238,
    TrackName: 239,
} as const;

/** Events and notes read at most (a project is a few thousand; a hostile one is cut). */
const MAX_EVENTS = 400_000;
const MAX_NOTES_PER_PATTERN = 20_000;
const MAX_PLAYLIST_ITEMS = 6000;
const PATTERN_BASE = 20480;
const CHANNEL_TYPES: Record<number, string> = { 0: 'Sampler', 2: 'Native', 3: 'Layer', 4: 'Instrument', 5: 'Automation' };

const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

/** FL 11.5 and later write text as UTF-16; older versions as ANSI. A trailing double NUL says it. */
function eventText(data: Uint8Array): string {
    const wide = data.length >= 2 && data[data.length - 1] === 0 && data[data.length - 2] === 0 && data.length % 2 === 0;
    const text = new TextDecoder(wide ? 'utf-16le' : 'latin1').decode(data);
    const z = text.indexOf('\0');
    return (z < 0 ? text : text.slice(0, z)).trim();
}

interface Channel { index: number; name: string; plugin: string; type: number }
interface Pattern { index: number; name: string; notes: { pos: number; len: number; key: number; vel: number }[]; noteCount: number }

export function parseFlp(bytes: Uint8Array): ProjectModel {
    if (bytes.length < 22 || String.fromCharCode(...bytes.subarray(0, 4)) !== 'FLhd') throw new Error('Not an FL Studio project (no FLhd header).');
    const headerLength = u32(bytes, 4);
    const format = u16(bytes, 8);
    const ppq = u16(bytes, 12) || 96;
    let p = 8 + headerLength;
    if (String.fromCharCode(...bytes.subarray(p, p + 4)) !== 'FLdt') throw new Error('Not an FL Studio project (no FLdt chunk).');
    const dataEnd = Math.min(bytes.length, p + 8 + u32(bytes, p + 4));
    p += 8;

    const meta: Record<string, string> = {};
    const channels = new Map<number, Channel>();
    const patterns = new Map<number, Pattern>();
    const trackNames: string[] = [];
    const playlist: { pos: number; item: number; len: number; rv: number }[] = [];
    let tempo = 120;
    let curChannel = -1;
    let curPattern = -1;
    let events = 0;
    const log: string[] = [];

    const channel = (i: number): Channel => {
        let c = channels.get(i);
        if (!c) { c = { index: i, name: '', plugin: '', type: -1 }; channels.set(i, c); }
        return c;
    };
    const pattern = (i: number): Pattern => {
        let q = patterns.get(i);
        if (!q) { q = { index: i, name: '', notes: [], noteCount: 0 }; patterns.set(i, q); }
        return q;
    };

    while (p < dataEnd && events < MAX_EVENTS) {
        const id = bytes[p++];
        let data: Uint8Array;
        let value = 0;
        if (id < 64) { data = bytes.subarray(p, p + 1); value = bytes[p]; p += 1; }
        else if (id < 128) { data = bytes.subarray(p, p + 2); value = u16(bytes, p); p += 2; }
        else if (id < 192) { data = bytes.subarray(p, p + 4); value = u32(bytes, p); p += 4; }
        else {
            let size = 0;
            let shift = 0;
            for (let guard = 0; guard < 5 && p < dataEnd; guard++) {
                const b = bytes[p++];
                size |= (b & 0x7f) << shift;
                shift += 7;
                if (!(b & 0x80)) break;
            }
            if (size < 0 || p + size > dataEnd) break;
            data = bytes.subarray(p, p + size);
            p += size;
        }
        events++;

        switch (id) {
            case E.NewChan: curChannel = value; channel(value); break;
            case E.NewPat: curPattern = value; pattern(value); break;
            case E.ChannelType: if (curChannel >= 0) channel(curChannel).type = value; break;
            case E.Tempo: if (!meta.fine) tempo = value || tempo; break;
            case E.FineTempo: tempo = value / 1000 || tempo; meta.fine = '1'; break;
            case E.PatName: if (curPattern >= 0) pattern(curPattern).name = eventText(data); break;
            case E.Title: meta.title = eventText(data); break;
            case E.Comment: meta.comment = eventText(data); break;
            case E.Version: meta.version = eventText(data); break;
            case E.Genre: meta.genre = eventText(data); break;
            case E.Author: meta.author = eventText(data); break;
            case E.DefPlugin: if (curChannel >= 0) channel(curChannel).plugin = eventText(data); break;
            case E.ChannelName: if (curChannel >= 0) channel(curChannel).name = eventText(data); break;
            case E.PatNotes: {
                if (curPattern < 0) break;
                const q = pattern(curPattern);
                for (let o = 0; o + 24 <= data.length; o += 24) {
                    q.noteCount++;
                    if (q.notes.length < MAX_NOTES_PER_PATTERN) q.notes.push({ pos: u32(data, o), len: u32(data, o + 8), key: u16(data, o + 12), vel: data[o + 21] });
                }
                break;
            }
            case E.Playlist: {
                for (let o = 0; o + 32 <= data.length && playlist.length < MAX_PLAYLIST_ITEMS; o += 32) {
                    playlist.push({ pos: u32(data, o), item: u16(data, o + 6), len: u32(data, o + 8), rv: u16(data, o + 12) });
                }
                break;
            }
            case E.TrackName: trackNames.push(eventText(data)); break;
            default: break;
        }
        if (id >= 192 && id < 208 && id !== E.PatName && id !== E.ChannelName) log.push(`${id}\t${eventText(data).slice(0, 200)}`);
    }

    const secondsPerTick = 60 / (tempo * ppq);
    const model = emptyModel('FL Studio project', log.join('\n'));
    model.source = capSource(`FL Studio ${meta.version ?? ''}  ppq ${ppq}  tempo ${tempo}\n${events} events\n\n${log.join('\n')}`);
    model.meta = [
        ['Version', meta.version ?? ''],
        ['Title', meta.title ?? ''],
        ['Author', meta.author ?? ''],
        ['Genre', meta.genre ?? ''],
        ['Comment', (meta.comment ?? '').slice(0, 300)],
        ['Tempo', `${Number(tempo.toFixed(3))} BPM`],
        ['PPQ', String(ppq)],
        ['File format', String(format)],
        ['Channels', String(channels.size)],
        ['Patterns', String([...patterns.values()].filter((q) => q.noteCount > 0 || q.name).length)],
    ];

    const noteCache = new Map<number, MidiNote[]>();
    const notesOf = (idx: number): MidiNote[] => {
        let n = noteCache.get(idx);
        if (!n) {
            n = (patterns.get(idx)?.notes ?? []).map((x) => ({ start: x.pos * secondsPerTick, length: x.len * secondsPerTick, key: Math.min(127, x.key), velocity: x.vel }));
            noteCache.set(idx, n);
        }
        return n;
    };

    const tracks = new Map<number, ReturnType<typeof newTrack>>();
    for (const it of playlist) {
        const trackNo = Math.max(1, 500 - it.rv);
        let tr = tracks.get(trackNo);
        if (!tr) {
            tr = newTrack(trackNames[trackNo - 1] || `Track ${trackNo}`, 'other');
            tracks.set(trackNo, tr);
        }
        const start = it.pos * secondsPerTick;
        const length = Math.max(it.len, 1) * secondsPerTick;
        let clip: TimelineClip;
        if (it.item > PATTERN_BASE) {
            const idx = it.item - PATTERN_BASE;
            const q = patterns.get(idx);
            const notes = notesOf(idx);
            clip = { start, length, name: q?.name || `Pattern ${idx}`, kind: 'midi', details: [['Pattern', String(idx)], ['Notes', String(q?.noteCount ?? 0)]], notes: notes.length ? notes : undefined };
        } else {
            const c = channels.get(it.item);
            const auto = c?.type === 5;
            clip = { start, length, name: c?.name || c?.plugin || `Clip ${it.item}`, kind: auto ? 'other' : 'audio', details: [['Channel', String(it.item)], ['Type', CHANNEL_TYPES[c?.type ?? -1] ?? '']].filter(([, v]) => v) as [string, string][] };
        }
        tr.clips.push(clip);
    }
    const ordered = [...tracks.entries()].sort((a, b) => a[0] - b[0]).map(([, t]) => t);
    for (const tr of ordered) {
        const hasMidi = tr.clips.some((c) => c.kind === 'midi');
        tr.kind = hasMidi ? 'midi' : tr.clips.some((c) => c.kind === 'audio') ? 'audio' : 'other';
    }
    model.timelines.push({ name: meta.title || 'Playlist', tracks: ordered, markers: [], offset: 0, meta: [] });

    model.tables.push({
        title: 'Channels',
        columns: ['#', 'Name', 'Plugin', 'Type'],
        rows: [...channels.values()].sort((a, b) => a.index - b.index).map((c) => [String(c.index), c.name, c.plugin, CHANNEL_TYPES[c.type] ?? '']),
    });
    model.tables.push({
        title: 'Patterns',
        columns: ['#', 'Name', 'Notes'],
        rows: [...patterns.values()].sort((a, b) => a.index - b.index).filter((q) => q.name || q.noteCount > 0).map((q) => [String(q.index), q.name, String(q.noteCount)]),
    });
    for (const c of channels.values()) if (c.plugin && /\.(wav|flac|ogg|mp3)$/i.test(c.plugin)) model.media.push(c.plugin);
    if (playlist.length === 0) model.warnings.push('The playlist holds no items.');
    if (playlist.length >= MAX_PLAYLIST_ITEMS) model.warnings.push(`Only the first ${MAX_PLAYLIST_ITEMS} playlist items are drawn.`);
    model.warnings.push('Tempo changes made by automation are not followed.');
    return model;
}
