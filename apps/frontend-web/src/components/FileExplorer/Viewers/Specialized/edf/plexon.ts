/**
 * Plexon `.plx`: a 7504-byte file header, 1020-byte DSP (spike) channel
 * headers, 296-byte event and slow (continuous) channel headers, then data
 * blocks, each a 16-byte block header and its 16-bit words. Block type 5 is
 * continuous data of one slow channel, type 4 an event, type 1 a spike. The
 * continuous channels are shown as signals, events and spike times (the first
 * few thousand per unit) as annotations. Layout after Plexon's "Offline SDK"
 * file format description as implemented by Neo's PlexonRawIO. The `.pl2`
 * format of newer systems is a different, undocumented layout.
 */

import {
    MAX_ANNOTATIONS, badFile, buildBiosignal, dataView, fixedText,
    type ChannelSpec, type OpenContext, type OpenedBiosignal,
} from './biosignal';
import type { EdfAnnotation, EdfDateTime } from './edfParser';

const SPIKE_LIMIT = 3000;
const GLOBAL = 7504, DSP = 1020, EVENT = 296, SLOW = 296;

export async function openPlexon(ctx: OpenContext): Promise<OpenedBiosignal> {
    const bytes = ctx.main.bytes;
    if (bytes.length < GLOBAL) throw badFile('too short for a Plexon header');
    const v = dataView(bytes);
    const le = true;
    if (v.getUint32(0, le) !== 0x58454c50) throw badFile('missing the "PLEX" magic number');
    const version = v.getInt32(4, le);
    const adFreq = v.getInt32(136, le);
    const nDsp = v.getInt32(140, le), nEvent = v.getInt32(144, le), nSlow = v.getInt32(148, le);
    if (nDsp < 0 || nDsp > 4096 || nEvent < 0 || nEvent > 4096 || nSlow < 0 || nSlow > 4096 || !(adFreq > 0)) {
        throw badFile(`channel counts ${nDsp}/${nEvent}/${nSlow}, tick rate ${adFreq}`);
    }
    const year = v.getInt32(160, le), month = v.getInt32(164, le), day = v.getInt32(168, le);
    const start: EdfDateTime | null = year >= 1980 && month >= 1 && month <= 12 && day >= 1 && day <= 31
        ? { year, month, day, hour: v.getInt32(172, le), minute: v.getInt32(176, le), second: v.getInt32(180, le) } : null;
    const slowBits = bytes[203] || 12;
    const slowMaxMv = v.getUint16(206, le);

    const eventAt = GLOBAL + DSP * nDsp, slowAt = eventAt + EVENT * nEvent, dataAt = slowAt + SLOW * nSlow;
    if (dataAt > bytes.length) throw badFile('channel headers are cut short');
    const eventNames = new Map<number, string>();
    for (let i = 0; i < nEvent; i++) {
        const o = eventAt + EVENT * i;
        eventNames.set(v.getInt32(o + 32, le), fixedText(bytes, o, 32) || `event ${i + 1}`);
    }
    interface Slow { name: string; freq: number; gain: number; enabled: boolean; chan: number }
    const slows = new Map<number, Slow>();
    for (let i = 0; i < nSlow; i++) {
        const o = slowAt + SLOW * i;
        const gain = v.getInt32(o + 40, le), preamp = v.getInt32(o + 48, le);
        let scale: number;
        if (version <= 101) scale = 5000 / (2048 * (gain || 1) * 1000);
        else if (version === 102) scale = 5000 / (2048 * (gain || 1) * (preamp || 1));
        else scale = (slowMaxMv || 5000) / (0.5 * 2 ** slowBits * (gain || 1) * (preamp || 1));
        const chan = v.getInt32(o + 32, le);
        slows.set(chan, { name: fixedText(bytes, o, 32) || `slow ${i + 1}`, freq: v.getInt32(o + 36, le), gain: scale, enabled: v.getInt32(o + 44, le) !== 0, chan });
    }

    // One pass over the blocks: remember where each slow channel's words are.
    const blocks = new Map<number, Array<{ pos: number; words: number }>>();
    const t0s = new Map<number, number>();
    const annotations: EdfAnnotation[] = [];
    let capped = false;
    const spikes = new Map<string, number>();
    let pos = dataAt;
    while (pos + 16 <= bytes.length) {
        const type = v.getUint16(pos, le), chan = v.getUint16(pos + 8, le), unit = v.getUint16(pos + 10, le);
        const nWave = v.getUint16(pos + 12, le), nWords = v.getUint16(pos + 14, le);
        const len = 16 + nWave * nWords * 2;
        if (pos + len > bytes.length) break;
        if (type === 5) {
            const list = blocks.get(chan) ?? [];
            if (list.length === 0) t0s.set(chan, (v.getUint16(pos + 2, le) * 2 ** 32 + v.getUint32(pos + 4, le)) / adFreq);
            list.push({ pos: pos + 16, words: nWave * nWords });
            blocks.set(chan, list);
        } else if (type === 4) {
            if (annotations.length >= MAX_ANNOTATIONS) capped = true;
            else {
                const t = (v.getUint16(pos + 2, le) * 2 ** 32 + v.getUint32(pos + 4, le)) / adFreq;
                const name = eventNames.get(chan) ?? `event ${chan}`;
                annotations.push({ onset: t, duration: null, record: 0, text: unit ? `${name} (${unit})` : name });
            }
        } else if (type === 1) {
            const key = `spike ch${chan}${unit ? String.fromCharCode(96 + unit) : ''}`;
            const seen = spikes.get(key) ?? 0;
            spikes.set(key, seen + 1);
            if (seen < SPIKE_LIMIT && annotations.length < MAX_ANNOTATIONS) {
                annotations.push({ onset: (v.getUint16(pos + 2, le) * 2 ** 32 + v.getUint32(pos + 4, le)) / adFreq, duration: null, record: 0, text: key });
            }
        }
        pos += len;
    }

    const channels: ChannelSpec[] = [];
    for (const [chan, list] of blocks) {
        const s = slows.get(chan);
        if (!s || !s.enabled || !(s.freq > 0)) continue;
        const starts: number[] = [];
        let n = 0;
        for (const b of list) { starts.push(n); n += b.words; }
        channels.push({
            label: s.name, unit: 'mV', fs: s.freq, n, t0: t0s.get(chan) ?? 0, gain: s.gain, digMin: -32768, digMax: 32767,
            samples: (i0, i1) => {
                const out = new Float32Array(i1 - i0);
                let lo = 0, hi = list.length - 1;
                while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= i0) lo = mid; else hi = mid - 1; }
                let k = lo;
                for (let i = i0; i < i1; i++) {
                    while (k + 1 < list.length && starts[k + 1] <= i) k++;
                    out[i - i0] = v.getInt16(list[k].pos + (i - starts[k]) * 2, le) * s.gain;
                }
                return out;
            },
        });
    }
    channels.sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
    const spikeNote = spikes.size > 0 ? `${[...spikes.values()].reduce((a, b) => a + b, 0)} spikes on ${spikes.size} units (first ${SPIKE_LIMIT} per unit shown as markers)` : '';
    const file = buildBiosignal({
        flavor: 'plexon', version: `Plexon PLX ${version}`, channels, annotations, annotationsCapped: capped, start,
        recordingRaw: [fixedText(bytes, 8, 128), spikeNote].filter(Boolean).join(' · '),
        truncated: ctx.main.truncated, headerBytes: dataAt,
    });
    return { file, headOnly: ctx.main.truncated };
}
