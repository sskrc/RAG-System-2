/**
 * Neuroscan CNT (`.cnt`, version 3.0): a 900-byte SETUP header, one 75-byte
 * electrode record per channel, then 16- or 32-bit little-endian integers,
 * in blocks of `channel_offset` samples per channel, then an event table (TEEG).
 * Counts become microvolts as (raw - baseline) * sensitivity * calib / 204.8.
 * Offsets follow the SETUP structure of Paul Bourke's description and
 * MNE-Python's reader (mne/io/cnt). ANT's eego CNT is a RIFF file with its
 * samples compressed (RAW3); it is recognised and reported, not decoded.
 */

import {
    MAX_ANNOTATIONS, badFile, buildBiosignal, dataView, fixedText, unsupported,
    type ChannelSpec, type OpenContext, type OpenedBiosignal,
} from './biosignal';
import type { EdfAnnotation } from './edfParser';
import { joinInfo } from './bioCommon';

const SETUP = 900, ELECTRODE = 75;

export async function openCnt(ctx: OpenContext): Promise<OpenedBiosignal> {
    const bytes = ctx.main.bytes;
    if (bytes.length >= 12 && fixedText(bytes, 0, 4) === 'RIFF' && fixedText(bytes, 8, 4) === 'CNT') {
        throw unsupported('this is an ANT eego CNT (RIFF, compressed RAW3), which is not decoded');
    }
    if (bytes.length < SETUP + ELECTRODE) throw badFile('too short for a Neuroscan header');
    const v = dataView(bytes);
    if (!fixedText(bytes, 0, 12).startsWith('Version')) throw badFile('no "Version 3.0" revision string');
    const nch = v.getUint16(370, true);
    const fs = v.getUint16(376, true);
    let nSamplesHeader = v.getInt32(864, true);
    const eventPos = v.getInt32(886, true);
    if (nch < 1 || nch > 1024) throw badFile(`channels = ${nch}`);
    if (fs < 1) throw badFile(`sampling rate = ${fs}`);
    const dataStart = SETUP + ELECTRODE * nch;
    if (bytes.length < dataStart) throw badFile('electrode table is cut short');

    // Bytes per sample: the data run up to the event table; 32-bit files hold twice the bytes per header sample.
    const dataEnd = eventPos > dataStart && eventPos <= bytes.length ? eventPos : bytes.length;
    const dataBytes = dataEnd - dataStart;
    let nb = 2;
    if (nSamplesHeader > 0 && dataBytes % nch === 0) {
        const per = dataBytes / nch / nSamplesHeader;
        if (per === 4) nb = 4;
    }
    const n = Math.floor(dataBytes / (nch * nb));
    if (n < 1) throw badFile('no samples');
    if (nSamplesHeader <= 0 || nSamplesHeader > n) nSamplesHeader = n;
    let blockSamples = v.getInt32(894, true);
    blockSamples = blockSamples > 1 ? Math.floor(blockSamples / nb) : 1;
    if (blockSamples < 1) blockSamples = 1;

    const channels: ChannelSpec[] = [];
    for (let c = 0; c < nch; c++) {
        const e = SETUP + ELECTRODE * c;
        const baseline = v.getInt16(e + 47, true);
        const sens = v.getFloat32(e + 59, true), calib = v.getFloat32(e + 71, true);
        const gain = sens * calib / 204.8 || 1;
        channels.push({
            label: fixedText(bytes, e, 10) || `ch${c + 1}`, unit: 'µV', fs, n, gain, digMin: -32768, digMax: 32767,
            samples: (i0, i1) => {
                const out = new Float32Array(i1 - i0);
                for (let i = i0; i < i1; i++) {
                    const chunk = Math.floor(i / blockSamples);
                    const p = dataStart + ((chunk * nch + c) * blockSamples + (i - chunk * blockSamples)) * nb;
                    if (p + nb > bytes.length) break;
                    out[i - i0] = ((nb === 4 ? v.getInt32(p, true) : v.getInt16(p, true)) - baseline) * gain;
                }
                return out;
            },
        });
    }

    // Event table: TEEG (type u8, size i32, offset i32), then 8-byte (type 1) or 19-byte (types 2, 3) records.
    const annotations: EdfAnnotation[] = [];
    let capped = false;
    if (eventPos > dataStart && eventPos + 9 <= bytes.length) {
        const type = bytes[eventPos];
        const size = v.getInt32(eventPos + 1, true);
        const stride = type === 1 ? 8 : type === 2 || type === 3 ? 19 : 0;
        if (stride) {
            const end = Math.min(bytes.length, eventPos + 9 + Math.max(0, size));
            for (let p = eventPos + 9; p + stride <= end; p += stride) {
                if (annotations.length >= MAX_ANNOTATIONS) { capped = true; break; }
                const stim = v.getUint16(p, true), keyboard = bytes[p + 2], pad = bytes[p + 3];
                let offset = v.getInt32(p + 4, true);
                if (type === 3) offset *= nb * nch;
                const sample = Math.max(0, Math.floor((offset - dataStart) / (nch * nb)) - 1);
                const pressed = pad & 0x0f;
                annotations.push({
                    onset: sample / fs, duration: null, record: 0,
                    text: pressed ? `KeyPad ${pressed}` : keyboard ? `Keyboard ${keyboard}` : String(stim),
                });
            }
        }
    }

    const file = buildBiosignal({
        flavor: 'cnt', version: `${fixedText(bytes, 0, 12)} (${nb * 8}-bit)`, channels, annotations, annotationsCapped: capped,
        patientRaw: joinInfo([fixedText(bytes, 121, 20), fixedText(bytes, 21, 20) && `(${fixedText(bytes, 21, 20)})`]),
        recordingRaw: joinInfo([fixedText(bytes, 205, 20), `${fixedText(bytes, 225, 10)} ${fixedText(bytes, 235, 12)}`.trim()]),
        truncated: ctx.main.truncated || (eventPos > bytes.length),
        headerBytes: dataStart,
    });
    return { file, headOnly: ctx.main.truncated };
}
