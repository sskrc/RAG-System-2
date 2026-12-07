/**
 * CRI HCA (High Compression Audio) decoder: header chunks, the optional cipher (none, the keyless
 * table, or the 56-bit key type), and the frame decoder (scalefactors, resolutions, spectral
 * coefficients, noise and high-band reconstruction, intensity stereo, a 128-point IMDCT).
 * Written from the published layout of the format and the clHCA / VGAudio decoders' behaviour.
 */

import { FormatError } from './bytes';
import { checkSize, type PcmClip } from './pcm';
import {
    ATH_BASE_CURVE, COS_TABLES, CRC_TABLE, IMDCT_WINDOW, INTENSITY_RATIO_TABLE, INVERT_TABLE, MAX_BIT_TABLE, RANGE_TABLE,
    READ_BIT_TABLE, READ_VAL_TABLE, SCALE_CONVERSION_TABLE, SCALING_TABLE, SIN_TABLES,
} from './hcaTables';

const SUBFRAMES = 8;
const SAMPLES = 128;
const FRAME_SAMPLES = SUBFRAMES * SAMPLES;
const MASK = 0x7f7f7f7f;

const DISCRETE = 0, STEREO_PRIMARY = 1, STEREO_SECONDARY = 2;

export interface HcaHeader {
    version: number;
    headerSize: number;
    channels: number;
    sampleRate: number;
    frameCount: number;
    encoderDelay: number;
    encoderPadding: number;
    frameSize: number;
    minResolution: number;
    maxResolution: number;
    trackCount: number;
    channelConfig: number;
    totalBandCount: number;
    baseBandCount: number;
    stereoBandCount: number;
    bandsPerHfrGroup: number;
    msStereo: number;
    athType: number;
    loop: { startFrame: number; endFrame: number; startDelay: number; endPadding: number } | null;
    /** 0 none, 1 keyless, 56 keyed. */
    cipher: number;
    comment: string;
    hfrGroupCount: number;
    /** Samples after the encoder's delay and padding. */
    sampleCount: number;
}

function crc16(bytes: Uint8Array, size: number): number {
    let sum = 0;
    for (let i = 0; i < size; i++) sum = ((sum << 8) & 0xffff) ^ CRC_TABLE[(sum >> 8) ^ bytes[i]];
    return sum;
}

/** Big-endian bit reader; reading past the end gives 0 (as the reference does). */
class BitReader {
    bit = 0;
    private readonly size: number;
    constructor(private readonly data: Uint8Array, bytes: number) { this.size = bytes * 8; }
    peek(n: number): number {
        if (n === 0 || this.bit + n > this.size) return 0;
        let v = 0;
        for (let i = 0; i < n;) {
            const pos = this.bit + i;
            const byte = this.data[pos >> 3];
            const avail = 8 - (pos & 7);
            const take = Math.min(avail, n - i);
            v = v * (1 << take) + ((byte >> (avail - take)) & ((1 << take) - 1));
            i += take;
        }
        return v;
    }
    read(n: number): number { const v = this.peek(n); this.bit += n; return v; }
    skip(n: number): void { this.bit += n; }
}

const isTag = (br: BitReader, tag: string): boolean => {
    const want = ((tag.charCodeAt(0) << 24) | (tag.charCodeAt(1) << 16) | (tag.charCodeAt(2) << 8) | tag.charCodeAt(3)) & MASK;
    return ((br.peek(32) & MASK) >>> 0) === (want >>> 0);
};

/** Reads and validates the header. Throws `FormatError` for anything that is not a decodable HCA. */
function readHcaHeader(bytes: Uint8Array): HcaHeader {
    if (bytes.length < 8) throw new FormatError('not HCA');
    const br = new BitReader(bytes, bytes.length);
    if (!isTag(br, 'HCA\0')) throw new FormatError('not HCA');
    br.skip(32);
    const version = br.read(16);
    const headerSize = br.read(16);
    if (![0x101, 0x102, 0x103, 0x200, 0x300].includes(version)) throw new FormatError(`HCA version ${version.toString(16)}`);
    if (bytes.length < headerSize) throw new FormatError('truncated header');
    if (crc16(bytes, headerSize) !== 0) throw new FormatError('HCA header checksum');
    let left = bytes.length - 8;

    const h: HcaHeader = {
        version, headerSize, channels: 0, sampleRate: 0, frameCount: 0, encoderDelay: 0, encoderPadding: 0, frameSize: 0, minResolution: 0,
        maxResolution: 0, trackCount: 0, channelConfig: 0, totalBandCount: 0, baseBandCount: 0, stereoBandCount: 0, bandsPerHfrGroup: 0,
        msStereo: 0, athType: 0, loop: null, cipher: 0, comment: '', hfrGroupCount: 0, sampleCount: 0,
    };
    if (left >= 0x10 && isTag(br, 'fmt\0')) {
        br.skip(32);
        h.channels = br.read(8);
        h.sampleRate = br.read(24);
        h.frameCount = br.read(32);
        h.encoderDelay = br.read(16);
        h.encoderPadding = br.read(16);
        if (h.channels < 1 || h.channels > 16 || h.frameCount === 0 || h.sampleRate < 1) throw new FormatError('HCA fmt chunk');
        left -= 0x10;
    } else throw new FormatError('HCA fmt chunk');

    if (left >= 0x10 && isTag(br, 'comp')) {
        br.skip(32);
        h.frameSize = br.read(16);
        h.minResolution = br.read(8);
        h.maxResolution = br.read(8);
        h.trackCount = br.read(8);
        h.channelConfig = br.read(8);
        h.totalBandCount = br.read(8);
        h.baseBandCount = br.read(8);
        h.stereoBandCount = br.read(8);
        h.bandsPerHfrGroup = br.read(8);
        h.msStereo = br.read(8);
        br.read(8);
        left -= 0x10;
    } else if (left >= 0x0c && isTag(br, 'dec\0')) {
        br.skip(32);
        h.frameSize = br.read(16);
        h.minResolution = br.read(8);
        h.maxResolution = br.read(8);
        h.totalBandCount = br.read(8) + 1;
        h.baseBandCount = br.read(8) + 1;
        h.trackCount = br.read(4);
        h.channelConfig = br.read(4);
        const stereoType = br.read(8);
        if (stereoType === 0) h.baseBandCount = h.totalBandCount;
        h.stereoBandCount = h.totalBandCount - h.baseBandCount;
        h.bandsPerHfrGroup = 0;
        left -= 0x0c;
    } else throw new FormatError('HCA comp chunk');

    if (left >= 0x08 && isTag(br, 'vbr\0')) { br.skip(32 + 32); left -= 0x08; throw new FormatError('variable bit rate HCA'); }
    if (left >= 0x06 && isTag(br, 'ath\0')) { br.skip(32); h.athType = br.read(16); left -= 0x06; }
    else h.athType = version < 0x200 ? 1 : 0;
    if (left >= 0x10 && isTag(br, 'loop')) {
        br.skip(32);
        h.loop = { startFrame: br.read(32), endFrame: br.read(32), startDelay: br.read(16), endPadding: br.read(16) };
        if (h.loop.startFrame > h.loop.endFrame || h.loop.endFrame >= h.frameCount) throw new FormatError('HCA loop chunk');
        left -= 0x10;
    }
    if (left >= 0x06 && isTag(br, 'ciph')) {
        br.skip(32);
        h.cipher = br.read(16);
        if (h.cipher !== 0 && h.cipher !== 1 && h.cipher !== 56) throw new FormatError('HCA cipher type');
        left -= 0x06;
    }
    if (left >= 0x08 && isTag(br, 'rva\0')) { br.skip(64); left -= 0x08; }
    if (left >= 0x05 && isTag(br, 'comm')) {
        br.skip(32);
        const len = br.read(8);
        if (len > left) throw new FormatError('HCA comment');
        let s = '';
        for (let i = 0; i < len; i++) s += String.fromCharCode(br.read(8));
        h.comment = s;
    }

    if (h.frameSize < 8) throw new FormatError('HCA frame size');
    if (version <= 0x200 ? h.minResolution !== 1 || h.maxResolution !== 15 : h.minResolution > h.maxResolution || h.maxResolution > 15) throw new FormatError('HCA resolution range');
    if (h.trackCount === 0) h.trackCount = 1;
    if (h.trackCount > h.channels) throw new FormatError('HCA track count');
    if (h.totalBandCount > SAMPLES || h.totalBandCount === 0 || h.baseBandCount + h.stereoBandCount > h.totalBandCount
        || h.baseBandCount + h.stereoBandCount === 0 || h.stereoBandCount > h.baseBandCount || h.bandsPerHfrGroup > SAMPLES) throw new FormatError('HCA band counts');
    const rest = h.totalBandCount - h.baseBandCount - h.stereoBandCount;
    h.hfrGroupCount = h.bandsPerHfrGroup < 1 ? 0 : Math.ceil(rest / h.bandsPerHfrGroup);
    h.sampleCount = Math.max(0, h.frameCount * FRAME_SAMPLES - h.encoderDelay - h.encoderPadding);
    return h;
}

// ───────────────────────── cipher ─────────────────────────

function cipherTable(type: number, key: bigint): Uint8Array {
    const t = new Uint8Array(256);
    if (type === 56 && key === 0n) type = 0;
    if (type === 0) {
        for (let i = 0; i < 256; i++) t[i] = i;
    } else if (type === 1) {
        let v = 0;
        for (let i = 1; i < 255; i++) {
            v = (v * 13 + 11) & 0xff;
            if (v === 0 || v === 0xff) v = (v * 13 + 11) & 0xff;
            t[i] = v;
        }
        t[255] = 255;
    } else {
        initKeyed(t, key);
    }
    return t;
}

function nibbleRow(key: number): number[] {
    const mul = ((key & 1) << 3) | 5, add = (key & 0xe) | 1;
    const out: number[] = [];
    let k = key >> 4;
    for (let i = 0; i < 16; i++) { k = (k * mul + add) & 0xf; out.push(k); }
    return out;
}

function initKeyed(table: Uint8Array, keyIn: bigint): void {
    let key = BigInt.asUintN(64, keyIn);
    if (key !== 0n) key -= 1n;
    const kc: number[] = [];
    for (let i = 0; i < 7; i++) { kc.push(Number(key & 0xffn)); key >>= 8n; }
    const seed = [
        kc[1], kc[1] ^ kc[6], kc[2] ^ kc[3], kc[2], kc[2] ^ kc[1], kc[3] ^ kc[4], kc[3], kc[3] ^ kc[2],
        kc[4] ^ kc[5], kc[4], kc[4] ^ kc[3], kc[5] ^ kc[6], kc[5], kc[5] ^ kc[4], kc[6] ^ kc[1], kc[6],
    ];
    const rowBase = nibbleRow(kc[0]);
    const base = new Uint8Array(256);
    for (let r = 0; r < 16; r++) {
        const cols = nibbleRow(seed[r]);
        for (let c = 0; c < 16; c++) base[r * 16 + c] = (rowBase[r] << 4) | cols[c];
    }
    let x = 0, pos = 1;
    for (let i = 0; i < 256; i++) {
        x = (x + 17) & 0xff;
        if (base[x] !== 0 && base[x] !== 0xff) table[pos++] = base[x];
    }
    table[0] = 0;
    table[255] = 255;
}

/** The key a wave inside an AWB gets: the archive's key scrambled with the archive's sub-key. */
export function awbSubKey(key: bigint, subKey: number): bigint {
    if (subKey === 0) return key;
    return BigInt.asUintN(64, key * ((BigInt(subKey) << 16n) | BigInt((~subKey & 0xffff) + 2)));
}

// ───────────────────────── frame decoder ─────────────────────────

interface Channel {
    type: number;
    codedCount: number;
    intensity: Uint8Array;
    scalefactors: Uint8Array;
    resolution: Uint8Array;
    noises: Uint8Array;
    noiseCount: number;
    validCount: number;
    gain: Float32Array;
    spectra: Float32Array[];
    temp: Float32Array;
    previous: Float32Array;
    wave: Float32Array[];
}

function channelTypes(channels: number, tracks: number, config: number, stereoBands: number): number[] {
    const types = new Array<number>(channels).fill(DISCRETE);
    const per = Math.floor(channels / tracks);
    if (stereoBands <= 0 || per <= 1) return types;
    const P = STEREO_PRIMARY, S = STEREO_SECONDARY, D = DISCRETE;
    for (let t = 0; t < tracks; t++) {
        let layout: number[];
        switch (per) {
            case 2: layout = [P, S]; break;
            case 3: layout = [P, S, D]; break;
            case 4: layout = config === 0 ? [P, S, P, S] : [P, S, D, D]; break;
            case 5: layout = config <= 2 ? [P, S, D, P, S] : [P, S, D, D, D]; break;
            case 6: layout = [P, S, D, D, P, S]; break;
            case 7: layout = [P, S, D, D, P, S, D]; break;
            case 8: layout = [P, S, D, D, P, S, P, S]; break;
            default: layout = new Array<number>(per).fill(D);
        }
        for (let i = 0; i < per; i++) types[t * per + i] = layout[i];
    }
    return types;
}

class HcaDecoder {
    readonly header: HcaHeader;
    private readonly ath = new Uint8Array(SAMPLES);
    private readonly cipher: Uint8Array;
    private readonly ch: Channel[];
    private random = 1;

    constructor(readonly bytes: Uint8Array, key: bigint = 0n) {
        const h = readHcaHeader(bytes);
        this.header = h;
        if (h.athType === 1) {
            let acc = 0;
            for (let i = 0; i < SAMPLES; i++) {
                acc += h.sampleRate;
                const index = acc >>> 13;
                if (index >= 654) { this.ath.fill(0xff, i); break; }
                this.ath[i] = ATH_BASE_CURVE[index];
            }
        }
        this.cipher = cipherTable(h.cipher, key);
        const types = channelTypes(h.channels, h.trackCount, h.channelConfig, h.stereoBandCount);
        this.ch = types.map(type => ({
            type,
            codedCount: h.baseBandCount + (type === STEREO_SECONDARY ? 0 : h.stereoBandCount),
            intensity: new Uint8Array(SUBFRAMES), scalefactors: new Uint8Array(SAMPLES), resolution: new Uint8Array(SAMPLES), noises: new Uint8Array(SAMPLES),
            noiseCount: 0, validCount: 0, gain: new Float32Array(SAMPLES),
            spectra: Array.from({ length: SUBFRAMES }, () => new Float32Array(SAMPLES)),
            temp: new Float32Array(SAMPLES), previous: new Float32Array(SAMPLES),
            wave: Array.from({ length: SUBFRAMES }, () => new Float32Array(SAMPLES)),
        }));
    }

    /** Decodes frame `index` (its bytes are read from the file, decrypted on a copy) into the channels' `wave`. */
    decodeFrame(index: number): void {
        const h = this.header;
        const start = h.headerSize + index * h.frameSize;
        if (start + h.frameSize > this.bytes.length) throw new FormatError('truncated frame');
        const data = this.bytes.slice(start, start + h.frameSize);
        if (((data[0] << 8) | data[1]) !== 0xffff) throw new FormatError('frame sync lost');
        if (crc16(data, h.frameSize) !== 0) throw new FormatError('frame checksum');
        for (let i = 0; i < data.length; i++) data[i] = this.cipher[data[i]];
        const br = new BitReader(data, h.frameSize);
        br.skip(16);
        const noiseLevel = br.read(9);
        const boundary = br.read(7);
        const packedNoise = (noiseLevel << 8) - boundary;
        for (const c of this.ch) {
            this.unpackScalefactors(c, br);
            this.unpackIntensity(c, br);
            this.calcResolution(c, packedNoise);
            for (let i = 0; i < c.codedCount; i++) c.gain[i] = SCALING_TABLE[c.scalefactors[i]] * RANGE_TABLE[c.resolution[i]];
        }
        for (let sf = 0; sf < SUBFRAMES; sf++) for (const c of this.ch) this.dequantize(c, br, sf);
        this.transform();
    }

    private unpackScalefactors(c: Channel, br: BitReader): void {
        const h = this.header;
        const cs = c.codedCount;
        const hs = c.type === STEREO_SECONDARY || h.hfrGroupCount === 0 || h.version <= 0x200 ? 0 : h.hfrGroupCount;
        const total = cs + hs;
        const sf = c.scalefactors;
        const deltaBits = br.read(3);
        if (deltaBits >= 6) {
            for (let i = 0; i < total; i++) sf[i] = br.read(6);
        } else if (deltaBits > 0) {
            const expected = (1 << deltaBits) - 1;
            let value = br.read(6);
            sf[0] = value;
            for (let i = 1; i < total; i++) {
                const delta = br.read(deltaBits);
                if (delta === expected) value = br.read(6);
                else {
                    const test = value + (delta - (expected >> 1));
                    if (test < 0 || test >= 64) throw new FormatError('bad scalefactor (wrong key?)');
                    value = (value - (expected >> 1) + delta) & 0x3f;
                }
                sf[i] = value;
            }
        } else sf.fill(0);
        for (let i = hs; i > 0; i--) sf[SAMPLES - 1 - hs + i] = sf[cs - 1 + i];
    }

    private unpackIntensity(c: Channel, br: BitReader): void {
        const h = this.header;
        if (c.type === STEREO_SECONDARY) {
            let value = br.peek(4);
            if (h.version <= 0x200) {
                c.intensity[0] = value;
                if (value < 15) {
                    br.skip(4);
                    for (let i = 1; i < SUBFRAMES; i++) c.intensity[i] = br.read(4);
                }
            } else if (value < 15) {
                br.skip(4);
                const deltaBits = br.read(2);
                c.intensity[0] = value;
                if (deltaBits === 3) {
                    for (let i = 1; i < SUBFRAMES; i++) c.intensity[i] = br.read(4);
                } else {
                    const bmax = (2 << deltaBits) - 1, bits = deltaBits + 1;
                    for (let i = 1; i < SUBFRAMES; i++) {
                        const delta = br.read(bits);
                        if (delta === bmax) value = br.read(4);
                        else {
                            value = value - (bmax >> 1) + delta;
                            if (value < 0 || value > 15) throw new FormatError('bad intensity');
                        }
                        c.intensity[i] = value;
                    }
                }
            } else {
                br.skip(4);
                c.intensity.fill(7);
            }
        } else if (h.version <= 0x200) {
            for (let i = 0; i < h.hfrGroupCount; i++) c.scalefactors[SAMPLES - h.hfrGroupCount + i] = br.read(6);
        }
    }

    private calcResolution(c: Channel, packedNoise: number): void {
        const h = this.header;
        let noiseCount = 0, validCount = 0;
        for (let i = 0; i < c.codedCount; i++) {
            let res = 0;
            const sf = c.scalefactors[i];
            if (sf > 0) {
                const noiseLevel = this.ath[i] + ((packedNoise + i) >> 8);
                const pos = noiseLevel + 1 - ((5 * sf) >> 1);
                if (pos < 0) res = 15;
                else if (pos <= 65) res = INVERT_TABLE[pos];
                else res = 0;
                if (res > h.maxResolution) res = h.maxResolution;
                else if (res < h.minResolution) res = h.minResolution;
                if (res < 1) c.noises[noiseCount++] = i;
                else c.noises[SAMPLES - 1 - validCount++] = i;
            }
            c.resolution[i] = res;
        }
        c.noiseCount = noiseCount;
        c.validCount = validCount;
        c.resolution.fill(0, c.codedCount);
    }

    private dequantize(c: Channel, br: BitReader, sf: number): void {
        const out = c.spectra[sf];
        for (let i = 0; i < c.codedCount; i++) {
            const res = c.resolution[i];
            const bits = MAX_BIT_TABLE[res];
            const code = br.read(bits);
            let q: number;
            if (res > 7) {
                const signed = (1 - ((code & 1) << 1)) * (code >> 1);
                if (signed === 0) br.skip(-1);
                q = signed;
            } else {
                const index = (res << 4) + code;
                br.skip(READ_BIT_TABLE[index] - bits);
                q = READ_VAL_TABLE[index];
            }
            out[i] = c.gain[i] * q;
        }
        out.fill(0, c.codedCount);
    }

    private reconstructNoise(c: Channel, sf: number): void {
        const h = this.header;
        if (h.minResolution > 0 || c.validCount === 0 || c.noiseCount === 0) return;
        if (h.msStereo && c.type !== STEREO_PRIMARY) return;
        let random = this.random;
        const sp = c.spectra[sf];
        for (let i = 0; i < c.noiseCount; i++) {
            random = (Math.imul(0x343fd, random) + 0x269ec3) >>> 0;
            const out = (random >>> 16) & 0x7fff;
            const rIndex = SAMPLES - c.validCount + ((out * c.validCount) >> 15);
            const target = c.noises[i], source = c.noises[rIndex];
            const d = c.scalefactors[target] - c.scalefactors[source] + 62;
            const sc = d < 0 ? 0 : d;
            sp[target] = SCALE_CONVERSION_TABLE[sc] * sp[source];
        }
        this.random = random;
    }

    private reconstructHigh(c: Channel, sf: number): void {
        const h = this.header;
        if (h.bandsPerHfrGroup === 0 || c.type === STEREO_SECONDARY) return;
        const sp = c.spectra[sf];
        const start = h.stereoBandCount + h.baseBandCount;
        let high = start, low = start - 1;
        const hfr = SAMPLES - h.hfrGroupCount;
        const limit = h.version <= 0x200 ? h.hfrGroupCount : h.hfrGroupCount >> 1;
        for (let g = 0; g < h.hfrGroupCount; g++) {
            const adjust = g < limit ? -1 : 1;
            if (high >= h.totalBandCount || low < 0) break;
            for (let i = 0; i < h.bandsPerHfrGroup; i++) {
                if (high >= h.totalBandCount || low < 0) break;
                const d = c.scalefactors[hfr + g] - c.scalefactors[low] + 63;
                sp[high] = SCALE_CONVERSION_TABLE[d < 0 ? 0 : d] * sp[low];
                high++;
                low += adjust;
            }
        }
        sp[high - 1] = 0;
    }

    private intensityStereo(l: Channel, r: Channel, sf: number): void {
        const h = this.header;
        if (l.type !== STEREO_PRIMARY) return;
        const ratioL = INTENSITY_RATIO_TABLE[r.intensity[sf]];
        const ratioR = Math.fround(2 - ratioL);
        const a = l.spectra[sf], b = r.spectra[sf];
        for (let band = h.baseBandCount; band < h.totalBandCount; band++) {
            const v = a[band];
            a[band] = v * ratioL;
            b[band] = v * ratioR;
        }
    }

    private midSide(l: Channel, r: Channel, sf: number): void {
        const h = this.header;
        if (!h.msStereo || l.type !== STEREO_PRIMARY) return;
        const ratio = 0.70710677;
        const a = l.spectra[sf], b = r.spectra[sf];
        for (let band = 0; band < h.baseBandCount; band++) {
            const x = a[band], y = b[band];
            a[band] = (x + y) * ratio;
            b[band] = (x - y) * ratio;
        }
    }

    private transform(): void {
        const h = this.header;
        const hfrChannels = h.channelConfig & 0x80 ? 1 : h.channels;
        for (let sf = 0; sf < SUBFRAMES; sf++) {
            for (let k = 0; k < hfrChannels; k++) {
                this.reconstructNoise(this.ch[k], sf);
                this.reconstructHigh(this.ch[k], sf);
            }
            if (h.stereoBandCount > 0) {
                for (let k = 0; k < h.channels - 1; k++) {
                    this.intensityStereo(this.ch[k], this.ch[k + 1], sf);
                    this.midSide(this.ch[k], this.ch[k + 1], sf);
                }
            }
            for (const c of this.ch) imdct(c, sf);
        }
    }

    /** The decoded samples of the last frame, channel by channel (1024 per channel). */
    frameChannel(k: number, out: Float32Array, at: number): void {
        for (let sf = 0; sf < SUBFRAMES; sf++) out.set(this.ch[k].wave[sf], at + sf * SAMPLES);
    }
}

/** Butterflies, DCT-IV twiddles and the overlapped window of the 128-point inverse transform. */
function imdct(c: Channel, sf: number): void {
    const half = SAMPLES / 2;
    const bits = 7;
    let src = c.spectra[sf], dst = c.temp;
    let count1 = 1, count2 = half;
    for (let i = 0; i < bits; i++) {
        let s = 0, d1 = 0, d2 = count2;
        for (let j = 0; j < count1; j++) {
            for (let k = 0; k < count2; k++) {
                const a = src[s++], b = src[s++];
                dst[d1++] = a + b;
                dst[d2++] = a - b;
            }
            d1 += count2;
            d2 += count2;
        }
        const t = src; src = dst; dst = t;
        count1 <<= 1;
        count2 >>= 1;
    }
    // After an odd number of passes the result sits in `temp`; the twiddles run from there back into the spectra.
    src = c.temp; dst = c.spectra[sf];
    count1 = half; count2 = 1;
    for (let i = 0; i < bits; i++) {
        const sin = SIN_TABLES[i], cos = COS_TABLES[i];
        let s1 = 0, s2 = count2, d1 = 0, d2 = count2 * 2 - 1, tb = 0;
        for (let j = 0; j < count1; j++) {
            for (let k = 0; k < count2; k++) {
                const a = src[s1++], b = src[s2++];
                const sn = sin[tb], cs = cos[tb];
                tb++;
                dst[d1++] = a * sn - b * cs;
                dst[d2--] = a * cs + b * sn;
            }
            s1 += count2;
            s2 += count2;
            d1 += count2;
            d2 += count2 * 3;
        }
        const t = src; src = dst; dst = t;
        count1 >>= 1;
        count2 <<= 1;
    }
    const dct = c.spectra[sf], wave = c.wave[sf], prev = c.previous;
    for (let i = 0; i < half; i++) {
        wave[i] = IMDCT_WINDOW[i] * dct[i + half] + prev[i];
        wave[i + half] = IMDCT_WINDOW[i + half] * dct[SAMPLES - 1 - i] - prev[i + half];
        prev[i] = IMDCT_WINDOW[SAMPLES - 1 - i] * dct[half - i - 1];
        prev[i + half] = IMDCT_WINDOW[half - i - 1] * dct[i];
    }
}

/** Decodes a whole HCA file into PCM. Loop points (in samples) come from the `loop` chunk. */
export function decodeHca(bytes: Uint8Array, key: bigint = 0n): PcmClip {
    const dec = new HcaDecoder(bytes, key);
    const h = dec.header;
    const total = h.frameCount * FRAME_SAMPLES;
    checkSize(total, h.channels);
    const full = Array.from({ length: h.channels }, () => new Float32Array(total));
    for (let f = 0; f < h.frameCount; f++) {
        dec.decodeFrame(f);
        for (let k = 0; k < h.channels; k++) dec.frameChannel(k, full[k], f * FRAME_SAMPLES);
    }
    const from = Math.min(h.encoderDelay, total);
    const channels = full.map(ch => ch.subarray(from, from + h.sampleCount));
    const clip: PcmClip = { sampleRate: h.sampleRate, channels };
    if (h.loop) {
        clip.loopStart = h.loop.startFrame * FRAME_SAMPLES - h.encoderDelay + h.loop.startDelay;
        clip.loopEnd = h.loop.endFrame * FRAME_SAMPLES - h.encoderDelay + (FRAME_SAMPLES - h.loop.endPadding);
        if (clip.loopStart < 0 || clip.loopEnd > h.sampleCount || clip.loopEnd <= clip.loopStart) { delete clip.loopStart; delete clip.loopEnd; }
    }
    return clip;
}
