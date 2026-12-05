/**
 * FIFF (`.fif`, Neuromag / Elekta / MNE-Python): a stream of tags, each a
 * 16-byte big-endian header (kind, type, size, next) and `size` bytes of data.
 * `next` is 0 for "the tag that follows", a file position, or -1 for the end.
 * The measurement info (channel count and rate, one 96-byte channel record per
 * channel with its calibration) sits in a MEAS_INFO block; raw data are
 * DATA_BUFFER tags inside a RAW_DATA block, each a (samples x channels) matrix
 * stored sample by sample. Evoked-response files keep one such matrix in an
 * EPOCH tag, read the same way. Reference: the FIFF format description of
 * MNE-Python (mne/_fiff/constants.py, tag.py).
 */

import {
    badFile, buildBiosignal, dataView, fixedText, unsupported,
    type ChannelSpec, type OpenContext, type OpenedBiosignal,
} from './biosignal';
import { dateFromUnix, joinInfo } from './bioCommon';

const K_FILE_ID = 100, K_BLOCK_START = 104, K_BLOCK_END = 105;
const K_NCHAN = 200, K_SFREQ = 201, K_CH_INFO = 203, K_MEAS_DATE = 204, K_COMMENT = 206;
const K_NAVE = 207, K_FIRST_SAMPLE = 208, K_EXPERIMENTER = 212;
const K_DATA_BUFFER = 300, K_DATA_SKIP = 301, K_EPOCH = 302;
const B_MEAS_INFO = 101, B_RAW_DATA = 102, B_EVOKED = 104, B_CONTINUOUS = 112;
const T_SHORT = 2, T_INT = 3, T_FLOAT = 4, T_DAU16 = 16;
const MATRIX = 0x40000000;
const MAX_TAGS = 4_000_000;

const KINDS: Record<number, string> = {
    1: 'MEG', 301: 'MEG ref', 2: 'EEG', 3: 'STIM', 201: 'MCG', 202: 'EOG', 302: 'EMG', 402: 'ECG',
    502: 'MISC', 602: 'RESP', 802: 'SEEG', 902: 'ECoG', 1002: 'FNIRS', 5: 'EXCI', 6: 'IAS', 7: 'SYST', 8: 'DIPOLE',
};

/** FIFF unit code to [display unit, factor from the base unit]. */
function unitOf(code: number): [string, number] {
    switch (code) {
        case 112: return ['fT', 1e15];
        case 201: return ['fT/cm', 1e13];
        case 107: return ['µV', 1e6];
        case 101: return ['Hz', 1];
        case 119: return ['°C', 1];
        default: return ['', 1];
    }
}

interface Chunk { pos: number; len: number }

export async function openFif(ctx: OpenContext): Promise<OpenedBiosignal> {
    const bytes = ctx.main.bytes;
    if (bytes.length < 32) throw badFile('too short for FIFF');
    const v = dataView(bytes);
    if (v.getInt32(0) !== K_FILE_ID || v.getInt32(4) !== 31) throw badFile('the first tag is not FIFF_FILE_ID');

    let nchan = 0, sfreq = 0, measDate: number | null = null, nave = 0, firstSample = 0;
    let comment = '', experimenter = '';
    const chInfos: number[] = [];
    const stack: number[] = [];
    const chunks: Chunk[] = [];
    const skips: Array<{ at: number; len: number }> = [];
    let dataType = 0;
    let pendingSkip = 0;
    let evoked: { pos: number; ntime: number; nrow: number; type: number } | null = null;
    let pos = 0, tags = 0;
    let measDone = false;
    while (pos + 16 <= bytes.length && tags++ < MAX_TAGS) {
        const kind = v.getInt32(pos), type = v.getInt32(pos + 4), size = v.getInt32(pos + 8), next = v.getInt32(pos + 12);
        if (size < 0) break;
        const d = pos + 16;
        const inside = (b: number) => stack.includes(b);
        const fits = d + size <= bytes.length;
        if (kind === K_BLOCK_START && fits && size >= 4) {
            const b = v.getInt32(d);
            if (b === B_MEAS_INFO && measDone) stack.push(-1); else stack.push(b);
        } else if (kind === K_BLOCK_END) {
            const b = stack.pop();
            if (b === B_MEAS_INFO) measDone = true;
        } else if (fits && inside(B_MEAS_INFO) && stack[stack.length - 1] === B_MEAS_INFO) {
            if (kind === K_NCHAN && size >= 4) nchan = v.getInt32(d);
            else if (kind === K_SFREQ && size >= 4) sfreq = v.getFloat32(d);
            else if (kind === K_CH_INFO && size >= 96) chInfos.push(d);
            else if (kind === K_MEAS_DATE && size >= 8) measDate = v.getInt32(d);
            else if (kind === K_COMMENT) comment = fixedText(bytes, d, size);
            else if (kind === K_EXPERIMENTER) experimenter = fixedText(bytes, d, size);
        } else if (fits && (inside(B_RAW_DATA) || inside(B_CONTINUOUS))) {
            if (kind === K_DATA_SKIP && size >= 4) pendingSkip = v.getInt32(d);
            else if (kind === K_FIRST_SAMPLE && size >= 4 && chunks.length === 0) firstSample = v.getInt32(d);
            else if (kind === K_DATA_BUFFER && nchan > 0) {
                const bw = type === T_FLOAT || type === T_INT ? 4 : type === T_SHORT || type === T_DAU16 ? 2 : 0;
                if (bw) {
                    dataType = type;
                    const len = Math.floor(size / (bw * nchan));
                    if (len > 0) {
                        if (pendingSkip > 0) {
                            skips.push({ at: chunks.reduce((a, c) => a + c.len, 0), len: pendingSkip * len });
                            chunks.push({ pos: -1, len: pendingSkip * len });
                        }
                        pendingSkip = 0;
                        chunks.push({ pos: d, len });
                    }
                }
            }
        } else if (fits && inside(B_EVOKED)) {
            if (kind === K_NAVE && size >= 4 && nave === 0) nave = v.getInt32(d);
            else if (kind === K_FIRST_SAMPLE && size >= 4 && evoked === null) firstSample = v.getInt32(d);
            else if (kind === K_EPOCH && !evoked && (type & MATRIX) && size >= 12) {
                const base = type & 0xffff;
                const ndim = v.getInt32(d + size - 4);
                if (ndim === 2 && (base === T_FLOAT || base === T_INT || base === T_SHORT || base === T_DAU16)) {
                    evoked = { pos: d, ntime: v.getInt32(d + size - 12), nrow: v.getInt32(d + size - 8), type: base };
                }
            }
        }
        if (next === 0) pos = d + size;
        else if (next > pos) pos = next;
        else break;
    }

    if (nchan <= 0 || sfreq <= 0) throw badFile('no channel count / sampling rate in the measurement info');
    if (chInfos.length < nchan) throw badFile(`${chInfos.length} channel records for ${nchan} channels`);
    if (chunks.length === 0 && evoked) {
        if (evoked.nrow !== nchan || evoked.ntime <= 0) throw unsupported('the evoked data do not match the channel count');
        chunks.push({ pos: evoked.pos, len: evoked.ntime });
        dataType = evoked.type;
    }
    if (chunks.length === 0) throw unsupported('no raw or evoked data in this FIFF file (a covariance, forward solution or other file)');

    const bw = dataType === T_FLOAT || dataType === T_INT ? 4 : 2;
    const starts: number[] = [];
    let total = 0;
    for (const c of chunks) { starts.push(total); total += c.len; }

    const locate = (i: number): number => {
        let lo = 0, hi = chunks.length - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (starts[mid] <= i) lo = mid; else hi = mid - 1;
        }
        return lo;
    };

    const channels: ChannelSpec[] = [];
    for (let c = 0; c < nchan; c++) {
        const at = chInfos[c];
        const kind = v.getInt32(at + 8);
        const range = v.getFloat32(at + 12), cal = v.getFloat32(at + 16);
        const [unit, unitScale] = unitOf(v.getInt32(at + 72));
        const scale = (range * cal || 1) * unitScale;
        const name = fixedText(bytes, at + 80, 16) || `ch${c + 1}`;
        channels.push({
            label: name, unit, transducer: KINDS[kind] ?? `kind ${kind}`, fs: sfreq, n: total,
            gain: scale, digMin: -32768, digMax: 32767,
            samples: (i0, i1) => {
                const out = new Float32Array(i1 - i0);
                let k = locate(i0);
                for (let i = i0; i < i1; i++) {
                    while (k + 1 < chunks.length && starts[k + 1] <= i) k++;
                    const ch = chunks[k];
                    if (ch.pos < 0) continue;
                    const p = ch.pos + ((i - starts[k]) * nchan + c) * bw;
                    const raw = dataType === T_FLOAT ? v.getFloat32(p) : dataType === T_INT ? v.getInt32(p) : v.getInt16(p);
                    out[i - i0] = raw * scale;
                }
                return out;
            },
        });
    }

    const file = buildBiosignal({
        flavor: 'fif', version: nave > 0 ? `FIFF evoked (${nave} averaged)` : 'FIFF',
        channels,
        annotations: skips.map(k => ({ onset: k.at / sfreq, duration: k.len / sfreq, text: 'acquisition skip', record: 0 })),
        start: measDate !== null ? dateFromUnix(measDate) : null,
        recordingRaw: joinInfo([comment, experimenter, firstSample ? `first sample ${firstSample}` : '']),
        truncated: ctx.main.truncated,
    });
    return { file, headOnly: ctx.main.truncated };
}
