/**
 * NeuroExplorer `.nex` (NEX1) and `.nex5`: a file header, then one fixed
 * header per variable (208 bytes in NEX1, 244 in NEX5) and the variables'
 * data. Variable types: 0 neuron (spike times), 1 event, 2 interval,
 * 3 waveforms, 5 continuous, 6 marker. Times are ticks of the file's clock
 * (`freq` Hz). Continuous variables become signals; events, markers,
 * intervals and spike times (the first few thousand per unit) become
 * annotations. Layout after Nex Technologies' file format description and
 * their nex5file reader. `.nex` is also the NEXUS tree format; `sniffNex`
 * tells them apart by the "NEX1" / "NEX5" magic.
 */

import {
    MAX_ANNOTATIONS, badFile, buildBiosignal, dataView, fixedText,
    type ChannelSpec, type OpenContext, type OpenedBiosignal,
} from './biosignal';
import type { EdfAnnotation } from './edfParser';

/** Head of a NeuroExplorer file: "NEX1" or "NEX5". */
export function sniffNex(head: Uint8Array): boolean {
    return head.length >= 8 && head[0] === 0x4e && head[1] === 0x45 && head[2] === 0x58 && (head[3] === 0x31 || head[3] === 0x35);
}

const SPIKE_LIMIT = 3000;

interface Var {
    type: number; name: string; offset: number; count: number;
    tsBytes: number; rate: number; adToMv: number; mvOffset: number; points: number; floatValues: boolean;
}

export async function openNeuroExplorer(ctx: OpenContext): Promise<OpenedBiosignal> {
    const bytes = ctx.main.bytes;
    if (!sniffNex(bytes)) throw badFile('missing the "NEX1" / "NEX5" magic');
    const v = dataView(bytes);
    const le = true;
    const nex5 = bytes[3] === 0x35;
    const freq = v.getFloat64(264, le);
    const nVar = v.getInt32(280, le);
    const headerEnd = nex5 ? 356 : 544;
    const varSize = nex5 ? 244 : 208;
    if (!(freq > 0) || nVar < 0 || nVar > 100_000) throw badFile(`clock ${freq}, variables ${nVar}`);
    if (headerEnd + nVar * varSize > bytes.length) throw badFile('variable headers are cut short');

    const vars: Var[] = [];
    for (let i = 0; i < nVar; i++) {
        const o = headerEnd + i * varSize;
        if (nex5) {
            vars.push({
                type: v.getInt32(o, le), name: fixedText(bytes, o + 8, 64), offset: Number(v.getBigUint64(o + 72, le)),
                count: Number(v.getBigUint64(o + 80, le)), tsBytes: v.getInt32(o + 88, le) === 1 ? 8 : 4,
                floatValues: v.getInt32(o + 92, le) === 1, rate: v.getFloat64(o + 96, le), adToMv: v.getFloat64(o + 136, le),
                mvOffset: v.getFloat64(o + 144, le), points: Number(v.getBigUint64(o + 152, le)),
            });
        } else {
            vars.push({
                type: v.getInt32(o, le), name: fixedText(bytes, o + 8, 64), offset: v.getUint32(o + 72, le), count: v.getInt32(o + 76, le),
                tsBytes: 4, floatValues: false, rate: v.getFloat64(o + 112, le), adToMv: v.getFloat64(o + 120, le),
                mvOffset: v.getFloat64(o + 140, le), points: v.getInt32(o + 128, le),
            });
        }
    }

    const ts = (at: number, tsBytes: number) => (tsBytes === 8 ? Number(v.getBigInt64(at, le)) : v.getInt32(at, le)) / freq;
    const channels: ChannelSpec[] = [];
    const annotations: EdfAnnotation[] = [];
    let capped = false;
    const push = (a: EdfAnnotation) => {
        if (annotations.length >= MAX_ANNOTATIONS) { capped = true; return false; }
        annotations.push(a);
        return true;
    };
    let neurons = 0;
    // Events and intervals before spike times, so a dense unit does not push them out of the list.
    const order = [...vars.keys()].sort((a, b) => (vars[a].type === 0 ? 1 : 0) - (vars[b].type === 0 ? 1 : 0));
    for (const idx of order) {
        const x = vars[idx];
        const label = x.name || `var ${idx + 1}`;
        if (x.offset <= 0 || x.count < 0) continue;
        const tb = x.tsBytes;
        if (x.type === 5) {
            const valuesAt = x.offset + x.count * (tb + (nex5 ? 4 : 4));
            const bw = x.floatValues ? 4 : 2;
            const n = Math.min(x.points, Math.floor((bytes.length - valuesAt) / bw));
            if (n < 1 || !(x.rate > 0) || x.count < 1 || x.offset + tb > bytes.length) continue;
            const gain = x.floatValues ? 1 : x.adToMv || 1, off = x.floatValues ? 0 : x.mvOffset;
            channels.push({
                label, unit: 'mV', fs: x.rate, n, t0: ts(x.offset, tb), gain, offset: off, digMin: -32768, digMax: 32767,
                samples: (i0, i1) => {
                    const out = new Float32Array(i1 - i0);
                    for (let i = i0; i < i1; i++) {
                        const p = valuesAt + i * bw;
                        out[i - i0] = x.floatValues ? v.getFloat32(p, le) : v.getInt16(p, le) * gain + off;
                    }
                    return out;
                },
            });
        } else if (x.type === 0 || x.type === 1 || x.type === 2 || x.type === 6 || x.type === 3) {
            const take = Math.min(x.count, Math.floor((bytes.length - x.offset) / tb));
            const limit = x.type === 0 || x.type === 3 ? Math.min(take, SPIKE_LIMIT) : take;
            if (x.type === 0 || x.type === 3) neurons++;
            for (let i = 0; i < limit; i++) {
                const onset = ts(x.offset + i * tb, tb);
                let duration: number | null = null;
                if (x.type === 2 && x.offset + (take + i + 1) * tb <= bytes.length) duration = ts(x.offset + (take + i) * tb, tb) - onset;
                if (!push({ onset, duration, text: label, record: 0 })) break;
            }
        }
    }
    const comment = fixedText(bytes, 8, 256);
    const file = buildBiosignal({
        flavor: 'nex', version: nex5 ? 'NEX5' : 'NEX1', channels, annotations, annotationsCapped: capped,
        recordingRaw: [comment, neurons ? `${neurons} units (first ${SPIKE_LIMIT} spikes each shown as markers)` : ''].filter(Boolean).join(' · '),
        truncated: ctx.main.truncated,
    });
    return { file, headOnly: ctx.main.truncated };
}
