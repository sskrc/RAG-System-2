/**
 * Axon Binary Format (`.abf`, pCLAMP / AxoScope): ABF1 ("ABF ", a fixed
 * header of 2048+ bytes) and ABF2 ("ABF2", a 512-byte header that points at
 * sections of 512-byte blocks). The data section holds 16-bit integers (or
 * 32-bit floats) interleaved by channel in sampling order; sweeps of an
 * episodic recording follow each other. Counts scale as
 * raw * (ADC range / resolution) / (instrument scale * signal gain * programmable
 * gain [* telegraph gain]) + instrument offset - signal offset.
 * Layout after Axon's ABF file format guide as implemented by pyABF.
 */

import {
    badFile, buildBiosignal, dataView, fixedText, unsupported,
    type ChannelSpec, type OpenContext, type OpenedBiosignal,
} from './biosignal';
import type { EdfAnnotation, EdfDateTime } from './edfParser';

interface AbfChannel {
    name: string;
    unit: string;
    gain: number;
    offset: number;
}

const BLOCK = 512;
const MAX_SWEEP_MARKS = 5000;

function dateOf(yyyymmdd: number, secs: number): EdfDateTime | null {
    const year = Math.floor(yyyymmdd / 10000), month = Math.floor(yyyymmdd / 100) % 100, day = yyyymmdd % 100;
    if (year < 1980 || month < 1 || month > 12 || day < 1 || day > 31) return null;
    return { year, month, day, hour: Math.floor(secs / 3600) % 24, minute: Math.floor(secs / 60) % 60, second: Math.floor(secs) % 60 };
}

export async function openAbf(ctx: OpenContext): Promise<OpenedBiosignal> {
    const bytes = ctx.main.bytes;
    if (bytes.length < 512) throw badFile('too short for an ABF header');
    const v = dataView(bytes);
    const sig = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
    const le = true;

    let nCh: number, intervalUs: number, total: number, dataPos: number, isFloat: boolean;
    let channels: AbfChannel[];
    let episodes: number, samplesPerEpisode: number;
    let start: EdfDateTime | null;
    let mode: number, version: string;
    const extra: string[] = [];

    if (sig === 'ABF2') {
        const section = (i: number) => {
            const o = 76 + 16 * i;
            return { block: v.getUint32(o, le), bytes: v.getUint32(o + 4, le), count: Number(v.getBigInt64(o + 8, le)) };
        };
        const proto = section(0), adc = section(1), strs = section(9), data = section(10);
        if (!proto.block || !adc.block || !data.block) throw badFile('missing protocol, ADC or data section');
        const po = proto.block * BLOCK;
        if (po + 126 > bytes.length || (adc.block + 0) * BLOCK + adc.count * 128 > bytes.length) throw badFile('sections are cut short');
        mode = v.getInt16(po, le);
        intervalUs = v.getFloat32(po + 2, le);
        samplesPerEpisode = v.getInt32(po + 22, le);
        const range = v.getFloat32(po + 110, le), res = v.getInt32(po + 118, le);
        nCh = adc.count;
        isFloat = v.getInt16(30, le) === 1;
        episodes = v.getUint32(12, le);
        total = data.count;
        dataPos = data.block * BLOCK;
        start = dateOf(v.getUint32(16, le), v.getUint32(20, le) / 1000);
        version = `ABF ${bytes[7]}.${bytes[6]}.${bytes[5]}.${bytes[4]}`.replace(/^ABF 2\.0\.0\.0$/, 'ABF 2.0');
        // Names and units are indices into the strings section, counted from the producing program's name.
        let strings: string[] = [];
        if (strs.block && (strs.block * BLOCK) + strs.bytes <= bytes.length) {
            const all = new TextDecoder('latin1').decode(bytes.subarray(strs.block * BLOCK, strs.block * BLOCK + strs.bytes)).split('\0');
            const first = all.findIndex(s => /^(clampex|axoscope|clampfit|axotape|patchxpress|pclamp)/i.test(s));
            strings = first >= 0 ? all.slice(first) : all;
        }
        if (strings[0]) extra.push(strings[0]);
        if (strings[1]) extra.push(strings[1]);
        channels = [];
        for (let i = 0; i < nCh; i++) {
            const o = adc.block * BLOCK + i * 128;
            let g = v.getFloat32(o + 40, le) * v.getFloat32(o + 48, le) * v.getFloat32(o + 28, le);
            if (v.getInt16(o + 2, le) && v.getFloat32(o + 6, le)) g *= v.getFloat32(o + 6, le);
            if (!g || !Number.isFinite(g)) g = 1;
            const nameIdx = v.getInt32(o + 74, le), unitIdx = v.getInt32(o + 78, le);
            channels.push({
                name: strings[nameIdx - 1] || `IN ${v.getInt16(o, le)}`,
                unit: strings[unitIdx - 1] ?? '',
                gain: (range / res) / g,
                offset: v.getFloat32(o + 44, le) - v.getFloat32(o + 52, le),
            });
        }
        if (!(range > 0) || !(res > 0)) throw badFile('ADC range / resolution');
    } else if (sig === 'ABF ') {
        mode = v.getInt16(8, le);
        total = v.getInt32(10, le);
        episodes = v.getInt32(16, le);
        dataPos = v.getInt32(40, le) * BLOCK;
        isFloat = v.getInt16(84, le) === 1;
        nCh = v.getInt16(120, le);
        intervalUs = v.getFloat32(122, le) * nCh;
        samplesPerEpisode = v.getInt32(138, le);
        const range = v.getFloat32(244, le), res = v.getInt32(252, le);
        const date = v.getInt32(20, le), time = v.getInt32(24, le);
        start = dateOf(date, time);
        version = `ABF ${v.getFloat32(4, le).toFixed(2)}`;
        if (nCh < 1 || nCh > 16) throw badFile(`channels = ${nCh}`);
        if (!(range > 0) || !(res > 0)) throw badFile('ADC range / resolution');
        channels = [];
        for (let i = 0; i < nCh; i++) {
            const ch = v.getInt16(410 + 2 * i, le);
            if (ch < 0 || ch > 15) throw badFile(`sampling sequence entry ${ch}`);
            const g = v.getFloat32(922 + 4 * ch, le) * v.getFloat32(1050 + 4 * ch, le) * v.getFloat32(730 + 4 * ch, le) || 1;
            channels.push({
                name: fixedText(bytes, 442 + 10 * ch, 10) || `IN ${ch}`,
                unit: fixedText(bytes, 602 + 8 * ch, 8),
                gain: (range / res) / g,
                offset: v.getFloat32(986 + 4 * ch, le) - v.getFloat32(1114 + 4 * ch, le),
            });
        }
    } else {
        throw badFile('missing "ABF " / "ABF2" signature');
    }
    if (nCh < 1 || nCh > 64) throw badFile(`channels = ${nCh}`);
    if (!(intervalUs > 0)) throw badFile(`sample interval = ${intervalUs}`);
    const fs = 1e6 / intervalUs;
    if (dataPos <= 0 || dataPos > bytes.length) throw badFile('data section is cut short or missing');
    const bw = isFloat ? 4 : 2;
    const available = Math.floor((bytes.length - dataPos) / bw);
    const truncated = ctx.main.truncated || available < total;
    const perChannel = Math.floor(Math.min(total || available, available) / nCh);
    if (perChannel < 1) throw unsupported('the file holds no samples');

    const specs: ChannelSpec[] = channels.map((c, k) => ({
        label: c.name, unit: c.unit, fs, n: perChannel, gain: c.gain, offset: c.offset, digMin: -32768, digMax: 32767,
        samples: (i0, i1) => {
            const out = new Float32Array(i1 - i0);
            for (let i = i0; i < i1; i++) {
                const p = dataPos + (i * nCh + k) * bw;
                out[i - i0] = (isFloat ? v.getFloat32(p, le) : v.getInt16(p, le) * c.gain) + (isFloat ? 0 : c.offset);
            }
            return out;
        },
    }));

    // Episodic modes: mark where each sweep starts.
    const annotations: EdfAnnotation[] = [];
    const sweepLen = samplesPerEpisode > 0 ? samplesPerEpisode / nCh : 0;
    if (mode !== 3 && episodes > 1 && sweepLen > 0) {
        for (let s = 0; s < Math.min(episodes, MAX_SWEEP_MARKS); s++) {
            if ((s * sweepLen) >= perChannel) break;
            annotations.push({ onset: s * sweepLen / fs, duration: sweepLen / fs, text: `sweep ${s + 1}`, record: 0 });
        }
    }
    const modeName: Record<number, string> = { 1: 'event-driven variable length', 2: 'event-driven fixed length', 3: 'gap-free', 4: 'oscilloscope', 5: 'episodic stimulation' };
    const file = buildBiosignal({
        flavor: 'abf', version, channels: specs, annotations, start,
        recordingRaw: [modeName[mode] ?? `mode ${mode}`, ...extra].join(' · '),
        truncated,
    });
    return { file, headOnly: ctx.main.truncated };
}
