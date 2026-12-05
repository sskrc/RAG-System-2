/**
 * WIN / WIN32 seismic waveforms (`.win`, `.win32`, NIED Hi-net): a file is a
 * run of one-second blocks. A block is a 4-byte length (big-endian), six BCD
 * bytes of time (yy mm dd hh mm ss) and one channel block per channel: the
 * channel number (WIN32 puts an organisation and a network byte before it), a
 * 16-bit word holding the size of one difference (high nibble: 0 for half a
 * byte, 1 to 4 bytes) and the samples per second (low 12 bits), the first
 * sample as a 32-bit integer, then the differences to the previous sample.
 * Whether the length counts its own four bytes and whether the organisation
 * and network bytes are there is decided by which reading makes the channel
 * blocks fill the first second exactly.
 */

import {
    badFile, buildBiosignal, dataView, unsupported,
    type ChannelSpec, type OpenContext, type OpenedBiosignal,
} from './biosignal';
import type { EdfDateTime } from './edfParser';

const MAX_SAMPLES = 150_000_000;

interface Layout { lengthIncludesSelf: boolean; channelHeader: number }

const LAYOUTS: Layout[] = [
    { lengthIncludesSelf: true, channelHeader: 2 }, { lengthIncludesSelf: false, channelHeader: 2 },
    { lengthIncludesSelf: true, channelHeader: 4 }, { lengthIncludesSelf: false, channelHeader: 4 },
];

const bcd = (b: number) => (b >> 4) * 10 + (b & 15);
const validBcd = (b: number) => (b >> 4) <= 9 && (b & 15) <= 9;

function timeAt(bytes: Uint8Array, p: number): EdfDateTime | null {
    for (let i = 0; i < 6; i++) if (!validBcd(bytes[p + i])) return null;
    const yy = bcd(bytes[p]), month = bcd(bytes[p + 1]), day = bcd(bytes[p + 2]);
    const hour = bcd(bytes[p + 3]), minute = bcd(bytes[p + 4]), second = bcd(bytes[p + 5]);
    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 60) return null;
    return { year: yy < 70 ? 2000 + yy : 1900 + yy, month, day, hour, minute, second };
}

/** Bytes of the differences of a channel block, or -1 when the header word is not plausible. */
function diffBytes(word: number): number {
    const code = word >> 12, rate = word & 0xfff;
    if (code > 4 || rate < 1) return -1;
    return code === 0 ? Math.ceil((rate - 1) / 2) : (rate - 1) * code;
}

/** Whether the channel blocks of the block at `p` fill it exactly under `layout`; the end of the block, or -1. */
function tiles(v: DataView, len: number, p: number, layout: Layout): number {
    if (p + 10 > len) return -1;
    const size = v.getUint32(p, false);
    const end = layout.lengthIncludesSelf ? p + size : p + 4 + size;
    if (size < 20 || end > len) return -1;
    let q = p + 10, channels = 0;
    while (q < end) {
        if (q + layout.channelHeader + 6 > end) return -1;
        const d = diffBytes(v.getUint16(q + layout.channelHeader, false));
        if (d < 0) return -1;
        q += layout.channelHeader + 2 + 4 + d;
        channels++;
    }
    return q === end && channels > 0 ? end : -1;
}

/** Head of a WIN file: the first second's time is valid BCD and its first channel header makes sense. */
export function sniffWin(head: Uint8Array): boolean {
    if (head.length < 24) return false;
    const v = dataView(head);
    if (!timeAt(head, 4)) return false;
    if (LAYOUTS.some(l => tiles(v, head.length, 0, l) > 0)) return true;
    // The first second can be longer than the head that was read: look at the first channel header only.
    const size = v.getUint32(0, false);
    if (size <= head.length) return false;
    return LAYOUTS.some(l => diffBytes(v.getUint16(10 + l.channelHeader, false)) >= 0 && (l.channelHeader === 2 || size > 0));
}

export async function openWin(ctx: OpenContext): Promise<OpenedBiosignal> {
    const bytes = ctx.main.bytes;
    if (bytes.length < 24) throw badFile('too short for a WIN file');
    const v = dataView(bytes);
    const start = timeAt(bytes, 4);
    if (!start) throw badFile('the first second block has no valid BCD time');
    const layout = LAYOUTS.find(l => tiles(v, bytes.length, 0, l) > 0);
    if (!layout) throw badFile('the channel blocks of the first second do not fill it under any known layout');

    interface Chan { id: string; rate: number; parts: Int32Array[]; count: number }
    const chans = new Map<string, Chan>();
    let seconds = 0, total = 0;
    for (let p = 0; p + 10 <= bytes.length;) {
        const end = tiles(v, bytes.length, p, layout);
        if (end < 0) break;
        let q = p + 10;
        while (q < end) {
            let id: string;
            if (layout.channelHeader === 4) id = `${bytes[q].toString(16).padStart(2, '0')}${bytes[q + 1].toString(16).padStart(2, '0')}:${v.getUint16(q + 2, false).toString(16).padStart(4, '0')}`;
            else id = v.getUint16(q, false).toString(16).padStart(4, '0');
            q += layout.channelHeader;
            const word = v.getUint16(q, false);
            const code = word >> 12, rate = word & 0xfff;
            q += 2;
            const out = new Int32Array(rate);
            let x = v.getInt32(q, false);
            out[0] = x;
            q += 4;
            if (code === 0) {
                for (let i = 1; i < rate; i++) {
                    const byte = bytes[q + ((i - 1) >> 1)];
                    const nib = (i - 1) & 1 ? byte & 15 : byte >> 4;
                    x += nib > 7 ? nib - 16 : nib;
                    out[i] = x;
                }
                q += Math.ceil((rate - 1) / 2);
            } else {
                for (let i = 1; i < rate; i++, q += code) {
                    let d = 0;
                    for (let b = 0; b < code; b++) d = (d << 8) | bytes[q + b];
                    const bits = 8 * code;
                    x += bits < 32 && d >= 2 ** (bits - 1) ? d - 2 ** bits : d | 0;
                    out[i] = x;
                }
            }
            total += rate;
            if (total > MAX_SAMPLES) throw unsupported('more than 150 million samples');
            let c = chans.get(id);
            if (!c) { c = { id, rate, parts: [], count: 0 }; chans.set(id, c); }
            if (c.rate === rate) { c.parts.push(out); c.count += rate; }
        }
        seconds++;
        p = end;
    }
    if (chans.size === 0) throw badFile('no channel blocks');

    const channels: ChannelSpec[] = [...chans.values()].map(c => {
        const data = new Float32Array(c.count);
        let at = 0;
        for (const part of c.parts) { data.set(part, at); at += part.length; }
        return {
            label: `ch ${c.id}`, unit: 'counts', fs: c.rate, n: c.count,
            samples: (i0: number, i1: number) => data.slice(i0, i1),
        };
    });
    channels.sort((a, b) => a.label.localeCompare(b.label));
    const file = buildBiosignal({
        flavor: 'win', version: layout.channelHeader === 4 ? 'WIN32' : 'WIN', channels, start,
        recordingRaw: `${seconds} s · ${chans.size} channels`,
        truncated: ctx.main.truncated,
    });
    return { file, headOnly: ctx.main.truncated };
}
