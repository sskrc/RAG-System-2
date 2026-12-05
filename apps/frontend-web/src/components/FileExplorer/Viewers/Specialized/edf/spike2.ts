/**
 * CED Spike2 data (`.smr`, SON32): a 512-byte file header, one 140-byte
 * header per channel, and data in linked disk blocks (a 20-byte block header,
 * then the items). Waveform channels are 16-bit (kind 1, value = raw * scale /
 * 6553.6 + offset) or float32 (kind 9); event and marker channels (kinds 2-5)
 * are lists of 32-bit times. One tick is `us_per_time * dtime_base` seconds and
 * a waveform channel samples every `l_chan_dvd` ticks. Layout after CED's
 * SON library and Neo's Spike2RawIO. The 64-bit `.smrx` is a different format
 * and is not read.
 */

import {
    MAX_ANNOTATIONS, badFile, buildBiosignal, dataView, fixedText, unsupported,
    type ChannelSpec, type OpenContext, type OpenedBiosignal,
} from './biosignal';
import type { EdfAnnotation } from './edfParser';

interface Block { pos: number; items: number }

/** A Pascal string: a length byte, then that many characters. */
function pascal(bytes: Uint8Array, at: number, max: number): string {
    const n = Math.min(bytes[at] ?? 0, max);
    return fixedText(bytes, at + 1, n);
}

export async function openSpike2(ctx: OpenContext): Promise<OpenedBiosignal> {
    const bytes = ctx.main.bytes;
    if (bytes.length < 512 + 140) throw badFile('too short for a Spike2 header');
    const v = dataView(bytes);
    const le = true;
    const systemId = v.getInt16(0, le);
    if (systemId < 1 || systemId > 8) throw unsupported(`file system version ${systemId} (only SON32, versions 1 to 8)`);
    if (!/^\(C\) CED/.test(fixedText(bytes, 2, 10))) throw badFile('missing the "(C) CED" mark');
    const usPerTime = v.getInt16(20, le), timePerAdc = v.getInt16(22, le);
    const nChan = v.getInt16(30, le);
    const chanSize = 140;
    const dtimeBase = systemId < 6 ? 1e-6 : v.getFloat64(44, le) || 1e-6;
    const tick = usPerTime * dtimeBase;
    if (nChan < 1 || nChan > 400 || !(tick > 0)) throw badFile(`channels = ${nChan}, tick = ${tick}`);

    const channels: ChannelSpec[] = [];
    const annotations: EdfAnnotation[] = [];
    let capped = false;

    for (let c = 0; c < nChan; c++) {
        const h = 512 + chanSize * c;
        if (h + 140 > bytes.length) break;
        const kind = bytes[h + 122];
        if (kind === 0) continue;
        const first = v.getInt32(h + 6, le), nBlocks = v.getUint16(h + 14, le) + (systemId >= 9 ? 65536 * v.getInt16(h + 20, le) : 0);
        const title = pascal(bytes, h + 108, 9) || `ch${c + 1}`;
        const chanDvd = v.getInt32(h + 102, le);
        const divide = v.getInt16(h + 138, le);
        const blocks: Block[] = [];
        let pos = first, t0 = 0;
        for (let k = 0; pos > 0 && k < nBlocks && k < 5_000_000; k++) {
            if (pos + 20 > bytes.length) break;
            const succ = v.getInt32(pos + 4, le), items = v.getUint16(pos + 18, le);
            if (k === 0) t0 = v.getInt32(pos + 8, le) * tick;
            blocks.push({ pos: pos + 20, items });
            pos = succ;
        }
        if (kind === 1 || kind === 9) {
            const interval = systemId < 6 ? divide * usPerTime * timePerAdc * 1e-6 : chanDvd * tick;
            if (!(interval > 0) || blocks.length === 0) continue;
            const bw = kind === 1 ? 2 : 4;
            const usable = blocks.filter(b => b.pos + b.items * bw <= bytes.length);
            const starts: number[] = [];
            let n = 0;
            for (const b of usable) { starts.push(n); n += b.items; }
            if (n === 0) continue;
            const scale = kind === 1 ? v.getFloat32(h + 124, le) / 6553.6 : 1;
            const offset = kind === 1 ? v.getFloat32(h + 128, le) : 0;
            const unit = pascal(bytes, h + 132, 5);
            channels.push({
                label: title, unit, fs: 1 / interval, n, t0, gain: scale || 1, offset, digMin: -32768, digMax: 32767,
                samples: (i0, i1) => {
                    const out = new Float32Array(i1 - i0);
                    let lo = 0, hi = usable.length - 1;
                    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= i0) lo = mid; else hi = mid - 1; }
                    let k = lo;
                    for (let i = i0; i < i1; i++) {
                        while (k + 1 < usable.length && starts[k + 1] <= i) k++;
                        const p = usable[k].pos + (i - starts[k]) * bw;
                        out[i - i0] = kind === 1 ? v.getInt16(p, le) * scale + offset : v.getFloat32(p, le);
                    }
                    return out;
                },
            });
        } else if (kind >= 2 && kind <= 5) {
            const stride = kind === 5 ? 8 : 4;
            outer: for (const b of blocks) {
                for (let i = 0; i < b.items; i++) {
                    const p = b.pos + i * stride;
                    if (p + stride > bytes.length) break outer;
                    if (annotations.length >= MAX_ANNOTATIONS) { capped = true; break outer; }
                    const code = kind === 5 ? bytes[p + 4] : 0;
                    annotations.push({
                        onset: v.getInt32(p, le) * tick, duration: null, record: 0,
                        text: kind === 5 && code ? `${title} ${String.fromCharCode(code)}` : title,
                    });
                }
            }
        }
    }
    if (channels.length === 0 && annotations.length === 0) throw unsupported('no waveform, event or marker channels could be read');

    const file = buildBiosignal({
        flavor: 'smr', version: `Spike2 SON32 v${systemId}`, channels, annotations, annotationsCapped: capped,
        truncated: ctx.main.truncated,
    });
    return { file, headOnly: ctx.main.truncated };
}
