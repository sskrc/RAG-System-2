/**
 * EGI / Philips MFF (`x.mff`, a folder): the recording of a Geodesic Sensor Net.
 *
 *   info.xml         <mffVersion> and <recordTime> (the start)
 *   sensorLayout.xml the sensors: <name>, <number>, <type> (0 EEG, 1 reference)
 *   signal1.bin      the EEG; signal2.bin (when present) the polygraph channels
 *
 * A signal file is a run of blocks: a 4-byte flag (1 = a header follows, 0 =
 * an empty block), the header's size, the data's size, the channel count, one
 * byte offset per channel, one word per channel (the sampling rate in the upper
 * three bytes, the bit depth, 32, in the lowest), an optional header, then the
 * samples as little-endian float32 in microvolts, a channel after a channel.
 * Every block is read for its length alone; the samples of a window are
 * decoded from the bytes in hand.
 * https://github.com/BEL-Public/mffpy (the block layout, `header_block.py`)
 *
 * The opened "file" is the folder: its parts are read as the files next to it
 * (`ctx.sibling`), so a share shows no more of the recording than it shares.
 */

import type { EdfDateTime } from './edfParser';
import {
    MAX_CHANNELS, badFile, buildBiosignal, dataView, decodeText, missing, unsupported,
    type ChannelSpec, type OpenContext, type OpenedBiosignal,
} from './biosignal';

interface Block {
    /** Start of the block's samples in the file. */
    data: number;
    /** Samples per channel. */
    samples: number;
}

interface SignalFile {
    bytes: Uint8Array;
    channels: number;
    rate: number;
    blocks: Block[];
    total: number;
}

const tag = (xml: string, name: string): string | null => {
    const m = new RegExp(`<${name}[^>]*>([^<]*)</${name}>`).exec(xml);
    return m ? m[1].trim() : null;
};

/** The wall-clock fields of an ISO 8601 time, as written (no zone applied). */
function startOf(text: string | null): EdfDateTime | null {
    const m = text ? /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)/.exec(text) : null;
    return m ? { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]), hour: Number(m[4]), minute: Number(m[5]), second: Number(m[6]) } : null;
}

function readSignal(bytes: Uint8Array): SignalFile {
    const view = dataView(bytes);
    const blocks: Block[] = [];
    let channels = 0;
    let rate = 0;
    let total = 0;
    let at = 0;
    while (at + 4 <= bytes.length) {
        if (view.getInt32(at, true) === 0) {
            at += 4;
            continue;
        }
        if (at + 16 > bytes.length) break;
        const headerSize = view.getInt32(at + 4, true);
        const dataSize = view.getInt32(at + 8, true);
        const nc = view.getInt32(at + 12, true);
        if (nc < 1 || nc > MAX_CHANNELS || headerSize < 20 + 8 * nc || dataSize < 4 * nc || dataSize % (4 * nc) !== 0) throw badFile('bad MFF block header');
        const wordAt = at + 16 + 4 * nc;
        if (wordAt + 4 > bytes.length) break;
        const word = view.getInt32(wordAt, true);
        const blockRate = word >>> 8;
        if ((word & 0xff) !== 32) throw unsupported(`MFF depth ${word & 0xff}`);
        if (channels === 0) {
            channels = nc;
            rate = blockRate;
        } else if (nc !== channels || blockRate !== rate) throw unsupported('MFF blocks that change shape');
        const samples = dataSize / 4 / nc;
        // A block cut short by the read limit is left out: its samples are not all here.
        if (at + headerSize + dataSize > bytes.length) break;
        blocks.push({ data: at + headerSize, samples });
        total += samples;
        at += headerSize + dataSize;
    }
    if (channels === 0 || rate === 0 || total === 0) throw badFile('no samples in signal1.bin');
    return { bytes, channels, rate, blocks, total };
}

const channelOf = (signal: SignalFile, c: number, label: string, unit: string): ChannelSpec => {
    const view = dataView(signal.bytes);
    // First sample index of every block, to find the block of sample i.
    const firsts: number[] = [];
    let running = 0;
    for (const b of signal.blocks) {
        firsts.push(running);
        running += b.samples;
    }
    return {
        label, unit, fs: signal.rate, n: signal.total,
        gain: 1, digMin: -200, digMax: 200,
        samples: (i0, i1) => {
            const out = new Float32Array(i1 - i0);
            let b = 0;
            while (b + 1 < firsts.length && firsts[b + 1] <= i0) b++;
            for (let i = i0; i < i1; i++) {
                while (b + 1 < firsts.length && firsts[b + 1] <= i) b++;
                const block = signal.blocks[b];
                out[i - i0] = view.getFloat32(block.data + (c * block.samples + (i - firsts[b])) * 4, true);
            }
            return out;
        },
    };
};

/** Sensor labels in file order for EEG and reference sensors (types 0 and 1), as `sensorLayout.xml` names them. */
function sensorLabels(xml: string): string[] {
    const labels: string[] = [];
    for (const m of xml.matchAll(/<sensor>([\s\S]*?)<\/sensor>/g)) {
        const type = Number(tag(m[1], 'type'));
        if (type !== 0 && type !== 1) continue;
        const name = tag(m[1], 'name');
        const number = tag(m[1], 'number');
        labels.push(type === 1 ? (name || 'VREF') : (name || `E${number ?? labels.length + 1}`));
    }
    return labels;
}

export async function openMff(ctx: OpenContext): Promise<OpenedBiosignal> {
    const info = await ctx.sibling('info.xml', 1 << 20);
    const first = await ctx.sibling('signal1.bin', ctx.maxBytes);
    if (!info && !first) throw badFile('not an MFF folder');
    if (!first) throw missing('signal1.bin');
    const infoText = info ? decodeText(info.bytes) : '';
    const signal = readSignal(first.bytes);
    const layout = await ctx.sibling('sensorLayout.xml', 4 << 20);
    const labels = layout ? sensorLabels(decodeText(layout.bytes)) : [];
    const channels: ChannelSpec[] = [];
    for (let c = 0; c < signal.channels; c++) {
        channels.push(channelOf(signal, c, labels.length === signal.channels ? labels[c] : `E${c + 1}`, 'µV'));
    }
    const polygraph = await ctx.sibling('signal2.bin', ctx.maxBytes);
    if (polygraph) {
        try {
            const second = readSignal(polygraph.bytes);
            for (let c = 0; c < second.channels; c++) channels.push(channelOf(second, c, `PIB${c + 1}`, 'µV'));
        } catch {
            // Only the EEG is shown when the polygraph file is of a shape this reader does not take.
        }
    }
    const version = tag(infoText, 'mffVersion');
    return {
        file: buildBiosignal({
            flavor: 'mff', version: version ? `MFF v${version}` : 'MFF', channels,
            start: startOf(tag(infoText, 'recordTime')),
            recordingRaw: tag(infoText, 'recordTime') ?? '',
            truncated: first.truncated,
        }),
        headOnly: first.truncated,
    };
}
