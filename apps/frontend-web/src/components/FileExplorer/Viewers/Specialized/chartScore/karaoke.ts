/**
 * Karaoke `.kar`: a Standard MIDI File whose text events are the lyrics. Syllables are Lyric
 * (0xFF 05) or Text (0xFF 01) events; in a text track `/` starts a new line and `\` a new
 * paragraph, and `@T` `@L` `@I` events are header records (title, language, information).
 * The track with the most syllables is read. Times come from the file's tempo map.
 */

import { CaptionError, type Cue } from './captions';

export interface KaraokeFile {
    cues: Cue[];
    info: [string, string][];
    tracks: number;
    division: number;
}

interface TextEvent { tick: number; type: number; text: string }

class Reader {
    pos: number;
    constructor(readonly b: Uint8Array, pos: number) { this.pos = pos; }
    u8(): number { return this.b[this.pos++] ?? 0; }
    vlq(): number {
        let v = 0;
        for (let i = 0; i < 4; i++) {
            const c = this.u8();
            v = (v << 7) | (c & 0x7f);
            if (!(c & 0x80)) break;
        }
        return v;
    }
}

const u32 = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const u16 = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1];

export function parseKar(bytes: Uint8Array): KaraokeFile {
    if (bytes.length < 14 || u32(bytes, 0) !== 0x4d546864) throw new CaptionError('not a MIDI file');
    const ntrks = u16(bytes, 10);
    const division = u16(bytes, 12);
    const tempos: { tick: number; us: number }[] = [];
    const tracks: TextEvent[][] = [];
    let pos = 8 + u32(bytes, 4);
    for (let t = 0; t < ntrks && pos + 8 <= bytes.length; t++) {
        const size = u32(bytes, pos + 4);
        const end = Math.min(bytes.length, pos + 8 + size);
        if (u32(bytes, pos) !== 0x4d54726b) { pos = end; continue; }
        const r = new Reader(bytes, pos + 8);
        const events: TextEvent[] = [];
        let tick = 0;
        let status = 0;
        while (r.pos < end) {
            tick += r.vlq();
            let s = r.u8();
            if (s < 0x80) { r.pos--; s = status; } else if (s < 0xf0) status = s;
            if (s === 0xff) {
                const type = r.u8();
                const len = r.vlq();
                const data = bytes.subarray(r.pos, Math.min(end, r.pos + len));
                r.pos += len;
                if (type === 0x51 && len === 3) tempos.push({ tick, us: (data[0] << 16) | (data[1] << 8) | data[2] });
                else if ((type === 0x05 || type === 0x01 || type === 0x03) && events.length < 200_000) {
                    events.push({ tick, type, text: new TextDecoder('shift_jis').decode(data) });
                } else if (type === 0x2f) break;
            } else if (s === 0xf0 || s === 0xf7) r.pos += r.vlq();
            else if ((s & 0xf0) === 0xc0 || (s & 0xf0) === 0xd0) r.pos += 1;
            else r.pos += 2;
        }
        tracks.push(events);
        pos = end;
    }
    tempos.sort((a, b) => a.tick - b.tick);
    const toSec = (tick: number): number => {
        if (division & 0x8000) {
            const fps = 256 - (division >> 8);
            return tick / (fps * (division & 0xff));
        }
        let sec = 0;
        let last = 0;
        let us = 500_000;
        for (const t of tempos) {
            if (t.tick >= tick) break;
            sec += ((t.tick - last) * us) / 1e6 / division;
            last = t.tick;
            us = t.us;
        }
        return sec + ((tick - last) * us) / 1e6 / division;
    };

    const info: [string, string][] = [];
    let best: TextEvent[] = [];
    for (const events of tracks) {
        const body: TextEvent[] = [];
        for (const e of events) {
            if (e.type === 0x03) continue;
            if (e.text.startsWith('@')) {
                const kind = { T: 'title', L: 'language', I: 'info', K: 'type', V: 'version' }[e.text[1]] ?? e.text.slice(0, 2);
                if (info.length < 12) info.push([kind, e.text.slice(2)]);
            } else body.push(e);
        }
        // Lyric events win over Text events of the same track.
        const lyric = body.filter(e => e.type === 0x05);
        const used = lyric.length > 0 ? lyric : body;
        if (used.length > best.length) best = used;
    }
    if (best.length === 0) throw new CaptionError('no lyrics');
    const lines: { start: number; text: string; end: number }[] = [];
    for (const e of best) {
        const mark = e.text[0] === '/' || e.text[0] === '\\';
        const text = e.text.replace(/^[/\\]/, '').replace(/[\r\n]+/g, '');
        const at = toSec(e.tick);
        if (mark || lines.length === 0) lines.push({ start: at, text: '', end: at });
        const line = lines[lines.length - 1];
        line.text += text;
        line.end = at;
    }
    const cues: Cue[] = [];
    lines.forEach((l, i) => {
        const text = l.text.trim();
        if (!text) return;
        const next = lines[i + 1];
        cues.push({ start: l.start, end: next ? Math.max(l.end + 0.5, Math.min(next.start, l.end + 4)) : l.end + 3, text });
    });
    if (cues.length === 0) throw new CaptionError('no lyrics');
    return { cues, info, tracks: ntrks, division };
}
