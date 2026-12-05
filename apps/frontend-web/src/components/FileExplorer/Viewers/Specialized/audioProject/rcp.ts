// Recomposer sequences (.rcp, .r36, .g36) converted to a standard MIDI file,
// which the MIDI player already plays. The layouts are the ones written down in
// ValleyBell's RCPFormat.txt (https://github.com/ValleyBell/MidiConverters):
// header v2 ("RCM-PC98V2.0", 4-byte events, .rcp and .r36) and header v3
// ("COME ON MUSIC RECOMPOSER RCP3.0", 6-byte events, .g36).
//
// Converted: notes (with the track's transposition and the rhythm table),
// program and bank changes, controllers, aftertouch, pitch bend, tempo
// changes, loops (an endless loop plays once) and repeated measures. Not
// converted: the device-specific commands (the user SysEx, the Yamaha and
// Roland parameter commands, the MKS-7 and the like) and the control files
// (CM6, GSD) a song names; they are counted, not sent.

import { fieldText, ProjectFormatError } from './model';

const SIG_V2 = 'RCM-PC98V2.0(C)COME ON MUSIC';
const SIG_V3 = 'COME ON MUSIC RECOMPOSER RCP3.0';
const MAX_STEPS = 4_000_000;
const MAX_MIDI_EVENTS = 1_500_000;
const MAX_LOOP_DEPTH = 16;
const MAX_CALL_DEPTH = 8;

export interface RcpTrackInfo {
    id: number;
    name: string;
    /** `A1`..`A16`, `B1`..`B16`, or '' for no device. */
    channel: string;
    transpose: number;
    rhythm: boolean;
    muted: boolean;
    events: number;
    notes: number;
}

export interface RcpInfo {
    generation: 'RCP' | 'G36';
    title: string;
    comments: string[];
    ticksPerQuarter: number;
    tempo: number;
    meter: string;
    trackCount: number;
    tracks: RcpTrackInfo[];
    skippedCommands: number;
}

export interface RcpConversion { midi: Uint8Array; info: RcpInfo }

const ascii = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));

/** The mark of a v2 or v3 file. */
export function looksLikeRcp(head: Uint8Array): boolean {
    return head.length >= 0x200 && (ascii(head, 0, SIG_V2.length) === SIG_V2 || ascii(head, 0, SIG_V3.length) === SIG_V3);
}

interface Ev { cmd: number; p0: number; p1: number; p2: number }
interface MidiEv { tick: number; order: number; bytes: number[] }

const signed7 = (v: number) => (v >= 0x40 ? v - 0x80 : v);
const signed8 = (v: number) => (v >= 0x80 ? v - 0x100 : v);

function vlq(n: number): number[] {
    const out = [n & 0x7f];
    for (let v = n >>> 7; v > 0; v >>>= 7) out.unshift((v & 0x7f) | 0x80);
    return out;
}

function trackChunk(events: MidiEv[], name: string): number[] {
    events.sort((a, b) => a.tick - b.tick || a.order - b.order);
    const body: number[] = [];
    if (name) {
        const bytes = Array.from(new TextEncoder().encode(name)).slice(0, 120);
        body.push(0x00, 0xff, 0x03, bytes.length, ...bytes);
    }
    let last = 0;
    for (const e of events) {
        body.push(...vlq(Math.max(0, e.tick - last)), ...e.bytes);
        last = Math.max(last, e.tick);
    }
    body.push(0x00, 0xff, 0x2f, 0x00);
    const n = body.length;
    return [0x4d, 0x54, 0x72, 0x6b, (n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255, ...body];
}

export function convertRcp(bytes: Uint8Array): RcpConversion {
    if (!looksLikeRcp(bytes)) throw new ProjectFormatError('Not a Recomposer file (no RCM-PC98V2.0 or RCP3.0 mark).');
    const v3 = ascii(bytes, 0, SIG_V3.length) === SIG_V3;
    const u16 = (o: number) => bytes[o] | (bytes[o + 1] << 8);
    const u32 = (o: number) => (bytes[o] | (bytes[o + 1] << 8) | (bytes[o + 2] << 16) | (bytes[o + 3] << 24)) >>> 0;
    const sjis = (at: number, n: number) => fieldText(bytes, at, n, 'shift_jis');

    let title: string, comments: string[] = [], tpq: number, tempo: number, num: number, den: number, bias: number, trackCount: number, rhythmAt: number, rhythmCount: number, dataAt: number;
    if (!v3) {
        title = sjis(0x20, 0x40);
        for (let i = 0; i < 12; i++) comments.push(sjis(0x60 + i * 0x1c, 0x1c));
        tpq = bytes[0x1c0] | (bytes[0x1e7] << 8);
        tempo = bytes[0x1c1];
        num = bytes[0x1c2];
        den = bytes[0x1c3];
        bias = signed8(bytes[0x1c5]);
        trackCount = bytes[0x1e6] || 18;
        rhythmAt = 0x206;
        rhythmCount = 32;
        dataAt = 0x586;
    } else {
        title = sjis(0x20, 0x80);
        for (let i = 0; i < 12; i++) comments.push(sjis(0xa0 + i * 0x1e, 0x1e));
        trackCount = u16(0x208);
        tpq = u16(0x20a);
        tempo = u16(0x20c);
        num = bytes[0x20e];
        den = bytes[0x20f];
        bias = signed8(bytes[0x211]);
        rhythmAt = 0x318;
        rhythmCount = 128;
        dataAt = 0xc98;
    }
    comments = comments.filter(Boolean);
    if (!tpq) tpq = 48;
    if (!tempo) tempo = 120;
    trackCount = Math.min(trackCount, 36);
    const evSize = v3 ? 6 : 4;
    const hdrSize = v3 ? 0x2e : 0x2c;

    const rhythmKeys: number[] = [];
    for (let i = 0; i < rhythmCount; i++) rhythmKeys.push(bytes[rhythmAt + i * 16 + 14] ?? 0);

    const out: MidiEv[][] = [];
    const conductor: MidiEv[] = [];
    const tempoEvent = (tick: number, bpm: number): MidiEv => {
        const us = Math.max(1, Math.min(0xffffff, Math.round(60_000_000 / Math.max(1, bpm))));
        return { tick, order: 0, bytes: [0xff, 0x51, 0x03, (us >>> 16) & 255, (us >>> 8) & 255, us & 255] };
    };
    conductor.push(tempoEvent(0, tempo));
    if (num > 0 && den > 0 && (den & (den - 1)) === 0) conductor.push({ tick: 0, order: 0, bytes: [0xff, 0x58, 0x04, num, Math.log2(den), 24, 8] });

    const infos: RcpTrackInfo[] = [];
    let pos = dataAt;
    let steps = 0;
    let total = 0;
    let skipped = 0;

    for (let ti = 0; ti < trackCount; ti++) {
        if (pos + hdrSize > bytes.length) break;
        const length = v3 ? u32(pos) : u16(pos);
        const base = v3 ? 4 : 2;
        const id = bytes[pos + base];
        const rhythmMode = bytes[pos + base + 1];
        const channelByte = bytes[pos + base + 2];
        const keyByte = bytes[pos + base + 3];
        const offset = signed8(bytes[pos + base + 4]);
        const mute = bytes[pos + base + 5] === 1;
        const name = sjis(pos + base + 6, 0x24);
        const end = Math.min(bytes.length, pos + length);
        if (length < hdrSize) break;

        const events: Ev[] = [];
        for (let p = pos + hdrSize; p + evSize <= end; p += evSize) {
            events.push(v3
                ? { cmd: bytes[p], p2: bytes[p + 1], p0: u16(p + 2), p1: u16(p + 4) }
                : { cmd: bytes[p], p0: bytes[p + 1], p1: bytes[p + 2], p2: bytes[p + 3] });
            if (bytes[p] === 0xfe) break;
        }
        const rhythm = rhythmMode === 0x80 || keyByte >= 0x80;
        const transpose = rhythm ? 0 : signed7(keyByte & 0x7f) + bias;
        let channel = channelByte === 0xff ? -1 : channelByte & 0x0f;
        const info: RcpTrackInfo = {
            id, name, channel: channelByte === 0xff ? '' : `${channelByte >= 0x10 ? 'B' : 'A'}${(channelByte & 0x0f) + 1}`,
            transpose, rhythm, muted: mute, events: events.length, notes: 0,
        };
        infos.push(info);
        pos = end;
        if (mute) { out.push([]); continue; }

        const track: MidiEv[] = [];
        const loops: { start: number; iter: number }[] = [];
        const calls: number[] = [];
        const at = (tick: number) => Math.max(0, tick + offset);
        let t = 0;
        let pc = 0;
        const chanBytes = (status: number, ...data: number[]) => (channel >= 0 ? [status | channel, ...data.map((d) => d & 0x7f)] : null);
        const push = (tick: number, order: number, b: number[] | null) => {
            if (b && total++ < MAX_MIDI_EVENTS) track.push({ tick: at(tick), order, bytes: b });
        };
        const target = (ev: Ev): number => (v3 ? ev.p1 - 0x30 : Math.floor((((ev.p2 << 8) | ev.p1) - hdrSize) / 4));

        while (pc >= 0 && pc < events.length && steps++ < MAX_STEPS && total < MAX_MIDI_EVENTS) {
            const ev = events[pc];
            const cmd = ev.cmd;
            if (cmd < 0x80) {
                if (ev.p1 > 0 && ev.p2 > 0 && channel >= 0) {
                    const key = rhythm ? rhythmKeys[cmd] ?? cmd : cmd + transpose;
                    if (key >= 0 && key <= 127) {
                        push(t, 2, chanBytes(0x90, key, ev.p2));
                        push(t + ev.p1, 0, chanBytes(0x80, key, 0));
                        info.notes++;
                    }
                }
                t += ev.p0;
                pc++;
                continue;
            }
            if (cmd >= 0xf0) {
                if (cmd === 0xfe) break;
                if (cmd === 0xf9) {
                    if (loops.length < MAX_LOOP_DEPTH) loops.push({ start: pc + 1, iter: 1 });
                    pc++;
                } else if (cmd === 0xf8) {
                    const top = loops[loops.length - 1];
                    const count = ev.p0 === 0 ? 1 : ev.p0;
                    if (top && top.iter < count) { top.iter++; pc = top.start; } else { loops.pop(); pc++; }
                } else if (cmd === 0xfc) {
                    const to = target(ev);
                    if (calls.length < MAX_CALL_DEPTH && to >= 0 && to < events.length && to !== pc) { calls.push(pc + 1); pc = to; } else pc++;
                } else if (cmd === 0xfd) {
                    pc = calls.length ? (calls.pop() as number) : pc + 1;
                } else pc++;
                continue;
            }
            switch (cmd) {
                case 0xe2: push(t, 1, chanBytes(0xb0, 0, ev.p2)); push(t, 1, chanBytes(0xc0, ev.p1)); break;
                case 0xe6: channel = ev.p1 === 0 ? -1 : (ev.p1 - 1) & 0x0f; break;
                case 0xe7: conductor.push(tempoEvent(at(t), (tempo * Math.max(1, ev.p1)) / 64)); break;
                case 0xea: push(t, 1, chanBytes(0xd0, ev.p1)); break;
                case 0xeb: push(t, 1, chanBytes(0xb0, ev.p1, ev.p2)); break;
                case 0xec: push(t, 1, chanBytes(0xc0, ev.p1)); break;
                case 0xed: push(t, 1, chanBytes(0xa0, ev.p1, ev.p2)); break;
                case 0xee: push(t, 1, chanBytes(0xe0, ev.p1, ev.p2)); break;
                case 0xe5: break;
                default: skipped++; break;
            }
            t += ev.p0;
            pc++;
        }
        // a note that was cut by the end of the track still ends where its gate says; nothing is left hanging
        out.push(track);
    }

    const chunks: number[] = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, (out.length + 1) & 255, (tpq >>> 8) & 255, tpq & 255];
    chunks.push(...trackChunk(conductor, title));
    out.forEach((events, i) => chunks.push(...trackChunk(events, infos[i]?.name ?? '')));
    return {
        midi: Uint8Array.from(chunks),
        info: {
            generation: v3 ? 'G36' : 'RCP',
            title,
            comments,
            ticksPerQuarter: tpq,
            tempo,
            meter: `${num}/${den}`,
            trackCount: infos.length,
            tracks: infos,
            skippedCommands: skipped,
        },
    };
}

