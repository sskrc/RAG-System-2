// NIfTI-1 / NIfTI-2 single-file (.nii) reader.
//
// Pure: bytes in, header + native-endian typed array out. No React, no DOM.
// Separate .hdr/.img pairs ("ni1" / "ni2" magic) are out of scope and are
// reported as such rather than misread.

export type NiftiErrorCode =
    | 'NOT_NIFTI'
    | 'PAIR_FILE'
    | 'UNSUPPORTED_DTYPE'
    | 'BAD_DIMS'
    | 'TRUNCATED'
    | 'TOO_LARGE'
    | 'BAD_HEADER'
    | 'UNSUPPORTED_ENCODING'
    | 'MISSING_DATA';

export class NiftiError extends Error {
    readonly code: NiftiErrorCode;
    readonly detail?: string;
    constructor(code: NiftiErrorCode, detail?: string) {
        super(detail ? `${code}: ${detail}` : code);
        this.code = code;
        this.detail = detail;
    }
}

export interface NiftiHeader {
    version: 1 | 2;
    littleEndian: boolean;
    /** dim[0..7] as stored (dim[0] = number of used dimensions). */
    dim: number[];
    /** pixdim[0..7]; pixdim[0] is qfac. */
    pixdim: number[];
    datatype: number;
    datatypeName: string;
    bitpix: number;
    voxOffset: number;
    sclSlope: number;
    sclInter: number;
    calMin: number;
    calMax: number;
    qformCode: number;
    sformCode: number;
    quatern: [number, number, number];
    qoffset: [number, number, number];
    /** srow_x, srow_y, srow_z, each 4 values. */
    srow: [number[], number[], number[]];
    xyztUnits: number;
    intentCode: number;
    intentName: string;
    intentP: [number, number, number];
    descrip: string;
    auxFile: string;
    sliceDuration: number;
    toffset: number;
    magic: string;
}

export type VoxelArray =
    | Uint8Array | Int8Array | Int16Array | Uint16Array | Int32Array | Uint32Array
    | Float32Array | Float64Array;

export interface NiftiVolume {
    header: NiftiHeader;
    nx: number;
    ny: number;
    nz: number;
    /** Product of dim[4..dim[0]]: every "volume" the time slider walks. */
    nvol: number;
    /** 1 for scalar data, 3 for RGB24, 4 for RGBA32 (interleaved per voxel). */
    components: 1 | 3 | 4;
    data: VoxelArray;
    /** Effective scaling (slope 1 / inter 0 when the header says "none"). */
    slope: number;
    inter: number;
    /** True when the stored values were converted (INT64 / UINT64 / complex). */
    converted: boolean;
}

interface DtypeInfo { name: string; bytes: number; components: 1 | 3 | 4 }

const DATATYPES: Readonly<Record<number, DtypeInfo>> = {
    2: { name: 'UINT8', bytes: 1, components: 1 },
    4: { name: 'INT16', bytes: 2, components: 1 },
    8: { name: 'INT32', bytes: 4, components: 1 },
    16: { name: 'FLOAT32', bytes: 4, components: 1 },
    32: { name: 'COMPLEX64', bytes: 8, components: 1 },
    64: { name: 'FLOAT64', bytes: 8, components: 1 },
    128: { name: 'RGB24', bytes: 3, components: 3 },
    256: { name: 'INT8', bytes: 1, components: 1 },
    512: { name: 'UINT16', bytes: 2, components: 1 },
    768: { name: 'UINT32', bytes: 4, components: 1 },
    1024: { name: 'INT64', bytes: 8, components: 1 },
    1280: { name: 'UINT64', bytes: 8, components: 1 },
    2304: { name: 'RGBA32', bytes: 4, components: 4 },
};

const datatypeName = (code: number): string => DATATYPES[code]?.name ?? `#${code}`;

/** Refuse volumes whose voxel data alone would exceed this many bytes. */
const MAX_VOXEL_BYTES = 1024 * 1024 * 1024;

const HOST_LE = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

const readString = (bytes: Uint8Array, off: number, len: number): string => {
    let s = '';
    for (let i = 0; i < len; i++) {
        const c = bytes[off + i];
        if (c === 0) break;
        s += String.fromCharCode(c);
    }
    return s.trim();
};

/**
 * Which NIfTI flavour and byte order the first bytes describe, or null.
 * Detection is by sizeof_hdr (348 / 540) in either byte order, exactly as the
 * reference implementation does.
 */
function sniffNifti(bytes: Uint8Array): { version: 1 | 2; littleEndian: boolean } | null {
    if (bytes.byteLength < 4) return null;
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const le = dv.getInt32(0, true);
    const be = dv.getInt32(0, false);
    if (le === 348) return { version: 1, littleEndian: true };
    if (be === 348) return { version: 1, littleEndian: false };
    if (le === 540) return { version: 2, littleEndian: true };
    if (be === 540) return { version: 2, littleEndian: false };
    return null;
}

export function parseNiftiHeader(bytes: Uint8Array): NiftiHeader {
    const sniff = sniffNifti(bytes);
    if (!sniff) throw new NiftiError('NOT_NIFTI');
    const { version, littleEndian: le } = sniff;
    const need = version === 1 ? 348 : 540;
    if (bytes.byteLength < need) throw new NiftiError('TRUNCATED', 'header');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    if (version === 1) {
        const magic = readString(bytes, 344, 4);
        if (magic === 'ni1') throw new NiftiError('PAIR_FILE');
        if (magic !== 'n+1') throw new NiftiError('NOT_NIFTI', `magic "${magic}"`);
        const i16 = (o: number) => dv.getInt16(o, le);
        const f32 = (o: number) => dv.getFloat32(o, le);
        const dim = Array.from({ length: 8 }, (_, i) => i16(40 + i * 2));
        const pixdim = Array.from({ length: 8 }, (_, i) => f32(76 + i * 4));
        const datatype = i16(70);
        return {
            version, littleEndian: le, dim, pixdim, datatype,
            datatypeName: datatypeName(datatype),
            bitpix: i16(72),
            voxOffset: f32(108),
            sclSlope: f32(112),
            sclInter: f32(116),
            calMax: f32(124),
            calMin: f32(128),
            sliceDuration: f32(132),
            toffset: f32(136),
            descrip: readString(bytes, 148, 80),
            auxFile: readString(bytes, 228, 24),
            qformCode: i16(252),
            sformCode: i16(254),
            quatern: [f32(256), f32(260), f32(264)],
            qoffset: [f32(268), f32(272), f32(276)],
            srow: [0, 1, 2].map(r => [0, 1, 2, 3].map(c => f32(280 + r * 16 + c * 4))) as [number[], number[], number[]],
            xyztUnits: bytes[123],
            intentCode: i16(68),
            intentName: readString(bytes, 328, 16),
            intentP: [f32(56), f32(60), f32(64)],
            magic,
        };
    }

    const magic = readString(bytes, 4, 4);
    if (magic === 'ni2') throw new NiftiError('PAIR_FILE');
    if (magic !== 'n+2') throw new NiftiError('NOT_NIFTI', `magic "${magic}"`);
    const i16 = (o: number) => dv.getInt16(o, le);
    const i32 = (o: number) => dv.getInt32(o, le);
    const f64 = (o: number) => dv.getFloat64(o, le);
    // int64 fields: exact up to 2^53, which is far beyond anything we load.
    const i64 = (o: number) => {
        const lo = dv.getUint32(o + (le ? 0 : 4), le);
        const hi = dv.getInt32(o + (le ? 4 : 0), le);
        return hi * 4294967296 + lo;
    };
    const dim = Array.from({ length: 8 }, (_, i) => i64(16 + i * 8));
    const pixdim = Array.from({ length: 8 }, (_, i) => f64(104 + i * 8));
    const datatype = i16(12);
    return {
        version, littleEndian: le, dim, pixdim, datatype,
        datatypeName: datatypeName(datatype),
        bitpix: i16(14),
        voxOffset: i64(168),
        sclSlope: f64(176),
        sclInter: f64(184),
        calMax: f64(192),
        calMin: f64(200),
        sliceDuration: f64(208),
        toffset: f64(216),
        descrip: readString(bytes, 240, 80),
        auxFile: readString(bytes, 320, 24),
        qformCode: i32(344),
        sformCode: i32(348),
        quatern: [f64(352), f64(360), f64(368)],
        qoffset: [f64(376), f64(384), f64(392)],
        srow: [0, 1, 2].map(r => [0, 1, 2, 3].map(c => f64(400 + r * 32 + c * 8))) as [number[], number[], number[]],
        xyztUnits: i32(500),
        intentCode: i32(504),
        intentName: readString(bytes, 508, 16),
        intentP: [f64(80), f64(88), f64(96)],
        magic,
    };
}

/** Spatial / temporal unit names from xyzt_units. */
export function spatialUnit(xyzt: number): string {
    switch (xyzt & 0x07) {
        case 1: return 'm';
        case 2: return 'mm';
        case 3: return 'µm';
        default: return '';
    }
}

export function temporalUnit(xyzt: number): string {
    switch (xyzt & 0x38) {
        case 8: return 's';
        case 16: return 'ms';
        case 24: return 'µs';
        case 32: return 'Hz';
        case 40: return 'ppm';
        case 48: return 'rad/s';
        default: return '';
    }
}

/** The handful of intent codes worth naming; others are shown as a number. */
export const INTENT_NAMES: Readonly<Record<number, string>> = {
    0: 'NONE', 2: 'CORREL', 3: 'TTEST', 4: 'FTEST', 5: 'ZSCORE', 6: 'CHISQ',
    7: 'BETA', 8: 'BINOM', 9: 'GAMMA', 10: 'POISSON', 11: 'NORMAL',
    22: 'PVAL', 23: 'LOGPVAL', 24: 'LOG10PVAL', 1001: 'ESTIMATE', 1002: 'LABEL',
    1003: 'NEURONAME', 1004: 'GENMATRIX', 1005: 'SYMMATRIX', 1006: 'DISPVECT',
    1007: 'VECTOR', 1008: 'POINTSET', 1009: 'TRIANGLE', 1010: 'QUATERNION',
    1011: 'DIMLESS', 2001: 'TIME_SERIES', 2002: 'NODE_INDEX', 2003: 'RGB_VECTOR',
    2004: 'RGBA_VECTOR', 2005: 'SHAPE',
};

const swapInPlace = (bytes: Uint8Array, size: number) => {
    if (size === 2) {
        for (let i = 0; i + 1 < bytes.length; i += 2) {
            const a = bytes[i]; bytes[i] = bytes[i + 1]; bytes[i + 1] = a;
        }
    } else if (size === 4) {
        for (let i = 0; i + 3 < bytes.length; i += 4) {
            let a = bytes[i]; bytes[i] = bytes[i + 3]; bytes[i + 3] = a;
            a = bytes[i + 1]; bytes[i + 1] = bytes[i + 2]; bytes[i + 2] = a;
        }
    } else if (size === 8) {
        for (let i = 0; i + 7 < bytes.length; i += 8) {
            for (let k = 0; k < 4; k++) {
                const a = bytes[i + k]; bytes[i + k] = bytes[i + 7 - k]; bytes[i + 7 - k] = a;
            }
        }
    }
};

/**
 * Parse a complete single-file NIfTI (already un-gzipped).
 * The returned `data` is a view on `bytes` when the file is native-endian and
 * aligned, otherwise a converted copy.
 */
/**
 * Where the voxels are and how many bytes they take, from the header alone.
 * Throws what loadNifti would for a header it cannot show.
 */
function niftiLayout(header: NiftiHeader) {
    const info = DATATYPES[header.datatype];
    if (!info) throw new NiftiError('UNSUPPORTED_DTYPE', String(header.datatype));
    const { dim } = header;
    const ndim = dim[0];
    if (!(ndim >= 1 && ndim <= 7)) throw new NiftiError('BAD_DIMS', `dim[0]=${ndim}`);
    const size = (i: number) => (i <= ndim ? Math.max(1, dim[i]) : 1);
    for (let i = 1; i <= ndim; i++) {
        if (!(dim[i] >= 0) || !Number.isFinite(dim[i])) throw new NiftiError('BAD_DIMS', `dim[${i}]=${dim[i]}`);
    }
    const nx = size(1), ny = size(2), nz = size(3);
    let nvol = 1;
    for (let i = 4; i <= ndim; i++) nvol *= size(i);
    const nvox = nx * ny * nz * nvol;
    const dataBytes = nvox * info.bytes;
    if (dataBytes > MAX_VOXEL_BYTES) throw new NiftiError('TOO_LARGE', String(dataBytes));
    // vox_offset < header size is invalid for .nii; the minimum is 352 (NIfTI-1)
    // / 544 (NIfTI-2) but some writers use exactly the header size.
    const minOffset = header.version === 1 ? 348 : 540;
    const offset = Math.max(Math.floor(header.voxOffset), minOffset);
    return { info, nx, ny, nz, nvol, nvox, dataBytes, offset };
}

/**
 * How many bytes of the (inflated) file the volume needs: vox_offset plus the
 * voxel data. null while `bytes` is too short to hold the header. Lets the
 * loader stop reading there, and refuse an oversized volume after its first
 * few hundred bytes instead of after downloading it (PA-211).
 */
export function niftiByteLength(bytes: Uint8Array): number | null {
    if (bytes.byteLength < 4) return null;
    const sniff = sniffNifti(bytes);
    if (sniff && bytes.byteLength < (sniff.version === 1 ? 348 : 540)) return null;
    const { offset, dataBytes } = niftiLayout(parseNiftiHeader(bytes));
    return offset + dataBytes;
}

export function loadNifti(bytes: Uint8Array): NiftiVolume {
    const header = parseNiftiHeader(bytes);
    const { info, nx, ny, nz, nvol, nvox, dataBytes, offset } = niftiLayout(header);
    if (offset + dataBytes > bytes.byteLength) {
        throw new NiftiError('TRUNCATED', `${bytes.byteLength} < ${offset + dataBytes}`);
    }

    const le = header.littleEndian;
    const abs = bytes.byteOffset + offset;
    const needSwap = le !== HOST_LE;
    const elem = info.components === 1 ? info.bytes : 1;
    const aligned = abs % elem === 0;
    const raw = (): Uint8Array => {
        if (!needSwap && aligned) return new Uint8Array(bytes.buffer, abs, dataBytes);
        const copy = bytes.slice(offset, offset + dataBytes);
        if (needSwap) swapInPlace(copy, header.datatype === 32 ? 4 : elem);
        return copy;
    };

    let data: VoxelArray;
    let converted = false;
    const r = raw();
    const buf = r.buffer as ArrayBuffer;
    switch (header.datatype) {
        case 2: case 128: case 2304: data = new Uint8Array(buf, r.byteOffset, dataBytes); break;
        case 256: data = new Int8Array(buf, r.byteOffset, nvox); break;
        case 4: data = new Int16Array(buf, r.byteOffset, nvox); break;
        case 512: data = new Uint16Array(buf, r.byteOffset, nvox); break;
        case 8: data = new Int32Array(buf, r.byteOffset, nvox); break;
        case 768: data = new Uint32Array(buf, r.byteOffset, nvox); break;
        case 16: data = new Float32Array(buf, r.byteOffset, nvox); break;
        case 64: data = new Float64Array(buf, r.byteOffset, nvox); break;
        case 1024: case 1280: {
            // Best effort: 64-bit integers become doubles (exact to 2^53).
            const words = new Uint32Array(buf, r.byteOffset, nvox * 2);
            const out = new Float64Array(nvox);
            const signed = header.datatype === 1024;
            const loW = HOST_LE ? 0 : 1, hiW = 1 - loW;
            for (let i = 0; i < nvox; i++) {
                const lo = words[2 * i + loW];
                const hiU = words[2 * i + hiW];
                const hi = signed ? hiU | 0 : hiU;
                out[i] = hi * 4294967296 + lo;
            }
            data = out; converted = true; break;
        }
        case 32: {
            // Complex: shown as magnitude.
            const f = new Float32Array(buf, r.byteOffset, nvox * 2);
            const out = new Float32Array(nvox);
            for (let i = 0; i < nvox; i++) out[i] = Math.hypot(f[2 * i], f[2 * i + 1]);
            data = out; converted = true; break;
        }
        default: throw new NiftiError('UNSUPPORTED_DTYPE', String(header.datatype));
    }

    const s = header.sclSlope;
    const useScale = Number.isFinite(s) && s !== 0 && info.components === 1;
    return {
        header, nx, ny, nz, nvol,
        components: info.components,
        data,
        slope: useScale ? s : 1,
        inter: useScale && Number.isFinite(header.sclInter) ? header.sclInter : 0,
        converted,
    };
}

/** Scaled value of voxel (i, j, k) in volume t (scalar data only). */
export function voxelValue(vol: NiftiVolume, i: number, j: number, k: number, t = 0): number {
    const idx = i + vol.nx * (j + vol.ny * (k + vol.nz * t));
    return vol.data[idx] * vol.slope + vol.inter;
}

/** RGB(A) components of a voxel (colour data only). */
export function voxelColor(vol: NiftiVolume, i: number, j: number, k: number, t = 0): number[] {
    const idx = (i + vol.nx * (j + vol.ny * (k + vol.nz * t))) * vol.components;
    return Array.from(vol.data.subarray(idx, idx + vol.components));
}

/** qform_code / sform_code names. */
export const XFORM_NAMES: Readonly<Record<number, string>> = {
    0: 'UNKNOWN', 1: 'SCANNER_ANAT', 2: 'ALIGNED_ANAT', 3: 'TALAIRACH', 4: 'MNI_152', 5: 'TEMPLATE_OTHER',
};
