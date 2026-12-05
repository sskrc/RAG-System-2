import { checkSize, fail, type Decoded } from './types';

/** Cineon's log curve: code 685 is reference white, 95 reference black, 0.002 density a step, 0.6 the gamma of the film. */
const cineonToLinear = (code: number, bits: number): number => {
    const cv = bits === 10 ? code : (code * 1023) / ((1 << bits) - 1);
    const black = Math.pow(10, ((95 - 685) * 0.002) / 0.6);
    return Math.max(0, (Math.pow(10, ((cv - 685) * 0.002) / 0.6) - black) / (1 - black));
};

interface Layout {
    width: number;
    height: number;
    channels: number;
    bits: number;
    /** 0 or 1: 10/12-bit words padded at the low end; 2: at the high end. */
    packing: number;
    offset: number;
    little: boolean;
    log: boolean;
    /** DPX descriptor 52 stores ABGR. */
    abgr: boolean;
    format: string;
    luma: boolean;
}

const readSamples = (b: Uint8Array, l: Layout): Decoded => {
    const { width, height, channels, bits } = l;
    checkSize(width, height);
    const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const perRow = width * channels;
    const data = new Float32Array(width * height * 3);
    const maxCode = bits === 32 ? 1 : (1 << bits) - 1;
    let rowStart = l.offset;
    // the stream is packed in 32-bit words for 10-bit (3 samples to a word), 16-bit units for 12 and 16, bytes for 8
    const sample = (rowBase: number, s: number): number => {
        if (bits === 8) return rowBase + s < b.length ? b[rowBase + s] : 0;
        if (bits === 16) return rowBase + s * 2 + 1 < b.length ? view.getUint16(rowBase + s * 2, l.little) : 0;
        if (bits === 12) {
            if (rowBase + s * 2 + 1 >= b.length) return 0;
            const v = view.getUint16(rowBase + s * 2, l.little);
            return l.packing === 2 ? v & 0xfff : v >> 4;
        }
        const w = Math.floor(s / 3);
        if (rowBase + w * 4 + 3 >= b.length) return 0;
        const word = view.getUint32(rowBase + w * 4, l.little);
        const k = s % 3;
        return l.packing === 2 ? (word >> (k * 10)) & 0x3ff : (word >> (22 - k * 10)) & 0x3ff;
    };
    const rowBytes = bits === 8 ? perRow : bits === 10 ? Math.ceil(perRow / 3) * 4 : perRow * 2;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const o = (y * width + x) * 3;
            const s0 = x * channels;
            let c0: number; let c1: number; let c2: number;
            if (l.luma || channels === 1) {
                c0 = c1 = c2 = sample(rowStart, s0);
            } else if (l.abgr) {
                c0 = sample(rowStart, s0 + 3); c1 = sample(rowStart, s0 + 2); c2 = sample(rowStart, s0 + 1);
            } else {
                c0 = sample(rowStart, s0); c1 = sample(rowStart, s0 + 1); c2 = sample(rowStart, s0 + 2);
            }
            if (l.log) {
                data[o] = cineonToLinear(c0, bits);
                data[o + 1] = cineonToLinear(c1, bits);
                data[o + 2] = cineonToLinear(c2, bits);
            } else {
                data[o] = c0 / maxCode; data[o + 1] = c1 / maxCode; data[o + 2] = c2 / maxCode;
            }
        }
        rowStart += rowBytes;
    }
    return {
        width, height, rgba: new Uint8ClampedArray(width * height * 4), format: l.format,
        bits: `${l.luma || channels === 1 ? 'Grey' : channels === 4 ? 'RGBA' : 'RGB'} ${bits}-bit${l.log ? ' log' : ''}`,
        hdr: { data, linear: l.log },
    };
};

/** DPX (SMPTE 268M): big- or little-endian header, 8/10/12/16-bit RGB, RGBA or luma; the log transfer curves are shown as linear light. */
export const decodeDpx = (b: Uint8Array): Decoded => {
    if (b.length < 820) return fail('not a DPX file');
    const magic = String.fromCharCode(b[0], b[1], b[2], b[3]);
    if (magic !== 'SDPX' && magic !== 'XPDS') return fail('not a DPX file');
    const little = magic === 'XPDS';
    const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const u16 = (o: number): number => view.getUint16(o, little);
    const u32 = (o: number): number => view.getUint32(o, little);
    const elements = u16(770);
    if (elements < 1) return fail('DPX has no image element');
    const descriptor = b[800];
    const transfer = b[801];
    const bits = b[803];
    const channelsByDescriptor: Record<number, number> = { 6: 1, 50: 3, 51: 4, 52: 4 };
    const channels = channelsByDescriptor[descriptor];
    if (!channels || ![8, 10, 12, 16].includes(bits)) return fail('unsupported DPX layout');
    return readSamples(b, {
        width: u32(772), height: u32(776), channels, bits, packing: u16(804), offset: u32(808) === 0xffffffff || u32(808) === 0 ? u32(4) : u32(808),
        little, log: transfer === 3 || transfer === 2, abgr: descriptor === 52, luma: descriptor === 6, format: 'DPX',
    });
};

/** Cineon (.cin): the film scanner's predecessor of DPX, always big-endian, 10-bit log RGB in practice. */
export const decodeCineon = (b: Uint8Array): Decoded => {
    if (b.length < 1024 || b[0] !== 0x80 || b[1] !== 0x2a || b[2] !== 0x5f || b[3] !== 0xd7) return fail('not a Cineon file');
    const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const channels = b[193];
    const bits = b[198];
    if (channels < 1 || channels > 8 || ![8, 10, 12, 16].includes(bits)) return fail('unsupported Cineon layout');
    return readSamples(b, {
        width: view.getUint32(200), height: view.getUint32(204), channels: Math.min(channels, 3), bits, packing: 0,
        offset: view.getUint32(4), little: false, log: true, abgr: false, luma: channels === 1, format: 'Cineon',
    });
};
