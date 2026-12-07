// What the microscopy readers hand the viewer: a file holds series (an image
// stack each), a series holds planes picked by channel / Z / time. A reader
// reads a plane when asked, so a multi-gigabyte file is never held whole.

export type PixelArray = Uint8Array | Uint16Array | Int16Array | Uint32Array | Int32Array | Float32Array | Float64Array;

export interface MicroPlane {
    width: number;
    height: number;
    data: PixelArray;
}

export interface MicroChannel {
    name: string;
    /** 0xRRGGBB the channel is drawn in; null when the file does not say. */
    color: number | null;
}

export type InfoRows = [string, string][];

export interface MicroSeries {
    name: string;
    width: number;
    height: number;
    sizeC: number;
    sizeZ: number;
    sizeT: number;
    channels: MicroChannel[];
    /** Bits per sample as stored. */
    bits: number;
    /** The channels are the red, green and blue of a picture (8 bits each): drawn as they are, over 0..255, not window by window. */
    rgb?: boolean;
    /** What the Z axis is: a focal step, or the B-scan of an OCT volume. */
    zLabel: 'z' | 'bscan';
    info: InfoRows;
    plane(c: number, z: number, t: number): Promise<MicroPlane>;
}

export interface MicroFile {
    format: string;
    info: InfoRows;
    series: MicroSeries[];
}

export type MicroscopyErrorCode = 'NOT_FORMAT' | 'UNSUPPORTED' | 'TOO_LARGE' | 'TRUNCATED';

export class MicroscopyError extends Error {
    constructor(readonly code: MicroscopyErrorCode, readonly detail = '') {
        super(detail ? `${code}: ${detail}` : code);
        this.name = 'MicroscopyError';
    }
}

/** Random access to the file's bytes (a range request per read for a file on the server). */
export interface ByteSource {
    size: number;
    read(start: number, length: number): Promise<Uint8Array>;
}

export const memorySource = (bytes: Uint8Array): ByteSource => ({
    size: bytes.length,
    read: async (start, length) => {
        if (start < 0 || start + length > bytes.length) throw new MicroscopyError('TRUNCATED', `${start}+${length} > ${bytes.length}`);
        return bytes.subarray(start, start + length);
    },
});

/** The largest single read a reader makes for pixels, so one plane cannot take the tab down. */
const MAX_PLANE_BYTES = 512 * 1024 * 1024;

export const checkPlane = (width: number, height: number, bytesPerSample: number) => {
    if (!(width > 0 && height > 0) || width * height * bytesPerSample > MAX_PLANE_BYTES) {
        throw new MicroscopyError('TOO_LARGE', `${width}x${height}`);
    }
};

export const u16 = (b: Uint8Array, o: number, le = true) => (le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]);
export const u32 = (b: Uint8Array, o: number, le = true) =>
    (le ? b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24) : (b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
export const u64 = (b: Uint8Array, o: number) => u32(b, o) + u32(b, o + 4) * 4294967296;

export const viewOf = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

/** Little-endian samples of `bytesPer` bytes as a typed array of their own (a copy, so alignment never matters). */
export function samplesOf(bytes: Uint8Array, count: number, kind: 'u' | 'i' | 'f', bytesPer: number, littleEndian = true): PixelArray {
    const dv = viewOf(bytes);
    switch (`${kind}${bytesPer}`) {
        case 'u1': return bytes.slice(0, count);
        case 'u2': { const o = new Uint16Array(count); for (let i = 0; i < count; i++) o[i] = dv.getUint16(i * 2, littleEndian); return o; }
        case 'i2': { const o = new Int16Array(count); for (let i = 0; i < count; i++) o[i] = dv.getInt16(i * 2, littleEndian); return o; }
        case 'u4': { const o = new Uint32Array(count); for (let i = 0; i < count; i++) o[i] = dv.getUint32(i * 4, littleEndian); return o; }
        case 'i4': { const o = new Int32Array(count); for (let i = 0; i < count; i++) o[i] = dv.getInt32(i * 4, littleEndian); return o; }
        case 'f4': { const o = new Float32Array(count); for (let i = 0; i < count; i++) o[i] = dv.getFloat32(i * 4, littleEndian); return o; }
        case 'f8': { const o = new Float64Array(count); for (let i = 0; i < count; i++) o[i] = dv.getFloat64(i * 8, littleEndian); return o; }
        default: throw new MicroscopyError('UNSUPPORTED', `${kind}${bytesPer * 8}`);
    }
}
