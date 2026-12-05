/**
 * BIOPAC AcqKnowledge (`.acq`, graph files of versions 2 to 5): a graph
 * header, one header per channel (name, units, scale, sample divider), a
 * foreign-data block, a pair of (sample size, type) per channel, then the
 * samples interleaved in the order the sampling pattern of the channel
 * dividers gives. A divider of n means "every n-th tick of the base rate".
 * Samples are 16-bit integers (scaled by the channel's scale and offset) or
 * 64-bit floats. The header offsets follow bioread (Nate Vack), which reverse
 * engineered them; files saved with compression are recognised, not decoded.
 */

import {
    badFile, buildBiosignal, dataView, fixedText, unsupported,
    type ChannelSpec, type OpenContext, type OpenedBiosignal,
} from './biosignal';

const V_400B = 61, V_370 = 38, V_381 = 41, V_430 = 124;
const MAX_CYCLE = 200_000;

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

export async function openAcq(ctx: OpenContext): Promise<OpenedBiosignal> {
    const bytes = ctx.main.bytes;
    if (bytes.length < 2600) throw badFile('too short for an AcqKnowledge header');
    const v = dataView(bytes);
    // The version is a small positive number; the byte order that makes it smaller is the file's.
    const verLe = v.getInt32(2, true), verBe = v.getInt32(2, false);
    const le = verLe > 0 && (verBe <= 0 || verLe <= verBe);
    const rev = le ? verLe : verBe;
    if (rev < 30 || rev > 400) throw badFile(`revision ${rev}`);
    const post4 = rev >= V_400B;
    const nCh = v.getInt16(10, le);
    const sampleTimeMs = v.getFloat64(16, le);
    if (nCh < 1 || nCh > 256) throw badFile(`channels = ${nCh}`);
    if (!(sampleTimeMs > 0)) throw badFile(`sample time = ${sampleTimeMs}`);
    const compressed = post4 ? v.getInt32(972, le) !== 0 : rev >= V_381 && v.getInt32(1936, le) !== 0;
    if (compressed) throw unsupported('this AcqKnowledge file was saved with compression, which is not decoded');

    let at = v.getInt32(6, le);
    if (rev >= V_430) {
        const pads = v.getInt16(2398, le);
        for (let i = 0; i < pads && at + 4 <= bytes.length; i++) at += v.getInt32(at, le);
    }
    interface Ch { name: string; unit: string; points: number; scale: number; offset: number; div: number }
    const chans: Ch[] = [];
    const latin = rev < V_400B;
    const text = (o: number, n: number) => {
        const s = fixedText(bytes, o, n, latin);
        return s;
    };
    for (let c = 0; c < nCh; c++) {
        if (at + 160 > bytes.length) throw badFile('channel headers are cut short');
        const len = v.getInt32(at, le);
        if (len < 120 || len > 20000) throw badFile(`channel header length ${len}`);
        let div = 1;
        if (post4) div = v.getInt16(at + 152, le) || 1;
        else if (rev >= V_370) div = v.getInt16(at + 250, le) || 1;
        chans.push({
            name: text(at + 6, 40), unit: text(at + 68, 20), points: v.getInt32(at + 88, le),
            scale: v.getFloat64(at + 92, le), offset: v.getFloat64(at + 100, le), div,
        });
        at += len;
    }
    // The foreign-data block, then (size, type) per channel; some files carry extra bytes before them, so look ahead.
    const foreign = post4 ? v.getInt32(at, le) : v.getInt16(at, le);
    if (foreign < 0 || at + foreign > bytes.length) throw badFile('foreign data block');
    const typesAt = at + foreign;
    let dataStart = -1;
    let types: Array<{ size: number; type: number }> = [];
    for (let shift = 0; shift < 4096 && typesAt + shift + 4 * nCh <= bytes.length; shift++) {
        const t: Array<{ size: number; type: number }> = [];
        let ok = true;
        for (let c = 0; c < nCh; c++) {
            const size = v.getInt16(typesAt + shift + 4 * c, le), type = v.getInt16(typesAt + shift + 4 * c + 2, le);
            if (!(type === 0 || type === 1 ? size === 8 : type === 2 && size === 2)) { ok = false; break; }
            t.push({ size, type });
        }
        if (ok) { types = t; dataStart = typesAt + shift + 4 * nCh; break; }
    }
    if (dataStart < 0) throw badFile('cannot find the channel data type table');

    // Sample pattern: base-rate ticks in which each channel has a sample.
    let lcm = 1;
    for (const c of chans) { lcm = (lcm * c.div) / gcd(lcm, c.div); if (lcm > MAX_CYCLE) throw unsupported('sample dividers give an unreasonably long pattern'); }
    const offsets: number[][] = chans.map(() => []);
    let cycleBytes = 0;
    for (let k = 0; k < lcm; k++) {
        for (let c = 0; c < nCh; c++) {
            if (k % chans[c].div === 0) { offsets[c].push(cycleBytes); cycleBytes += types[c].size; }
        }
    }
    const fs = 1000 / sampleTimeMs;
    const specs: ChannelSpec[] = [];
    chans.forEach((ch, c) => {
        const perCycle = offsets[c].length;
        const size = types[c].size, float = size === 8;
        const maxByFile = Math.floor((bytes.length - dataStart) / cycleBytes) * perCycle;
        const n = Math.max(0, Math.min(ch.points, maxByFile + perCycle));
        if (n < 1) return;
        const scale = float ? 1 : ch.scale || 1, off = float ? 0 : ch.offset;
        specs.push({
            label: ch.name || `CH${c + 1}`, unit: ch.unit, fs: fs / ch.div, n, gain: scale, offset: off, digMin: -32768, digMax: 32767,
            samples: (i0, i1) => {
                const out = new Float32Array(i1 - i0);
                for (let i = i0; i < i1; i++) {
                    const cycle = Math.floor(i / perCycle);
                    const p = dataStart + cycle * cycleBytes + offsets[c][i - cycle * perCycle];
                    if (p + size > bytes.length) break;
                    out[i - i0] = float ? v.getFloat64(p, le) : v.getInt16(p, le) * scale + off;
                }
                return out;
            },
        });
    });
    if (specs.length === 0) throw unsupported('no samples in the file');
    const file = buildBiosignal({
        flavor: 'acq', version: `AcqKnowledge (revision ${rev})`, channels: specs,
        truncated: ctx.main.truncated, headerBytes: dataStart,
    });
    return { file, headOnly: ctx.main.truncated };
}
