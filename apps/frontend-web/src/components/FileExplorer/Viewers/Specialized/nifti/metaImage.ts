// MetaImage (.mha with the data after the header, .mhd with `ElementDataFile`
// naming a .raw / .zraw next to it). https://itk.org/Wiki/ITK/MetaIO/Documentation
//
// CompressedData is zlib. Coordinates are LPS (ITK's), turned into RAS for the
// viewer when the header states an offset or a transform.

import { AbortedError } from './gzip';
import { NiftiError } from './niftiParser';
import {
    SCALAR_TYPES, decodeSamples, fetchBytes, headerText, rawToVolume, sampleBytes, siblingPath, unzlibCapped,
    type MedContext, type MedVolume, type RawSpec, type ScalarType,
} from './rawVolume';

const TYPES: Record<string, ScalarType> = {
    MET_CHAR: SCALAR_TYPES.int8, MET_UCHAR: SCALAR_TYPES.uint8,
    MET_SHORT: SCALAR_TYPES.int16, MET_USHORT: SCALAR_TYPES.uint16,
    MET_INT: SCALAR_TYPES.int32, MET_UINT: SCALAR_TYPES.uint32, MET_LONG: SCALAR_TYPES.int32, MET_ULONG: SCALAR_TYPES.uint32,
    MET_LONG_LONG: SCALAR_TYPES.int64, MET_ULONG_LONG: SCALAR_TYPES.uint64,
    MET_FLOAT: SCALAR_TYPES.float32, MET_DOUBLE: SCALAR_TYPES.float64,
};

interface MhdHeader {
    fields: Map<string, string>;
    /** Where the data starts when `ElementDataFile = LOCAL`. */
    dataStart: number;
}

/** `Key = Value` lines, up to and including the `ElementDataFile` line. */
function parseMhdHeader(bytes: Uint8Array): MhdHeader {
    const fields = new Map<string, string>();
    let at = 0;
    const limit = Math.min(bytes.length, 1 << 20);
    let first = true;
    while (at < limit) {
        let end = at;
        while (end < limit && bytes[end] !== 10) end++;
        const line = headerText(bytes.subarray(at, end)).replace(/\r$/, '');
        at = end + 1;
        const eq = line.indexOf('=');
        if (eq < 0) {
            if (first && line.trim()) throw new NiftiError('NOT_NIFTI', 'MetaImage header');
            continue;
        }
        first = false;
        const key = line.slice(0, eq).trim().toLowerCase();
        fields.set(key, line.slice(eq + 1).trim());
        if (key === 'elementdatafile') return { fields, dataStart: at };
    }
    throw new NiftiError('BAD_HEADER', 'no ElementDataFile');
}

const nums = (s: string | undefined): number[] => (s ? s.split(/\s+/).filter(Boolean).map(Number) : []);
const isTrue = (s: string | undefined) => /^(true|1|yes)$/i.test(s ?? '');
const pad3 = (v: number[]) => [v[0] ?? 0, v[1] ?? 0, v[2] ?? 0];

function mhdSpec(f: Map<string, string>): RawSpec {
    const typeName = (f.get('elementtype') ?? '').toUpperCase();
    const type = TYPES[typeName];
    if (!type) throw new NiftiError('UNSUPPORTED_DTYPE', typeName || '?');
    const ndims = Number(f.get('ndims'));
    const dimSize = nums(f.get('dimsize'));
    if (!(ndims >= 1 && ndims <= 4) || dimSize.length !== ndims) throw new NiftiError('BAD_DIMS', `NDims ${f.get('ndims')} DimSize ${f.get('dimsize')}`);
    const channels = Math.max(1, Number(f.get('elementnumberofchannels') ?? 1) || 1);
    const spacing = nums(f.get('elementspacing') ?? f.get('elementsize'));
    const matrix = nums(f.get('transformmatrix') ?? f.get('rotation') ?? f.get('orientation'));
    const offset = nums(f.get('offset') ?? f.get('position') ?? f.get('origin'));
    const oriented = matrix.length >= ndims * ndims || offset.length > 0;
    // Row i of the matrix is the direction of axis i.
    const dirOf = (i: number): number[] | null => (matrix.length >= ndims * ndims ? pad3(matrix.slice(i * ndims, i * ndims + ndims)) : null);
    const sp = (i: number) => (spacing[i] > 0 ? spacing[i] : 1);
    const scaled = (i: number): number[] | null => {
        const d = dirOf(i);
        if (d) {
            const len = Math.hypot(d[0], d[1], d[2]) || 1;
            return d.map(v => (v / len) * sp(i));
        }
        return null;
    };
    const lead = channels > 1 ? 1 : 0;
    return {
        type,
        littleEndian: !isTrue(f.get('elementbyteordermsb') ?? f.get('binarydatabyteordermsb')),
        sizes: [...(channels > 1 ? [channels] : []), ...dimSize],
        spatial: [...(channels > 1 ? [false] : []), ...dimSize.map(() => true)],
        directions: [...(lead ? [null] : []), ...dimSize.map((_, i) => (oriented ? (scaled(i) ?? (() => { const e = [0, 0, 0]; e[i] = sp(i); return e; })()) : null))],
        spacing: [...(lead ? [1] : []), ...dimSize.map((_, i) => sp(i))],
        origin: pad3(offset),
        signs: [-1, -1, 1],
        oriented,
        unit: 2,
    };
}

export async function loadMetaImage(ctx: MedContext): Promise<MedVolume> {
    const bytes = (await fetchBytes(ctx.contentUrl, { signal: ctx.signal }))!;
    if (ctx.signal.aborted) throw new AbortedError();
    const { fields, dataStart } = parseMhdHeader(bytes);
    const spec = mhdSpec(fields);
    const need = sampleBytes(spec);
    const dataFile = fields.get('elementdatafile') ?? '';
    const compressed = isTrue(fields.get('compresseddata'));

    let region: Uint8Array;
    if (/^LOCAL$/i.test(dataFile)) {
        region = bytes.subarray(dataStart);
        const size = Number(fields.get('compresseddatasize'));
        if (compressed && size > 0) region = region.subarray(0, size);
    } else {
        if (/^LIST\b/i.test(dataFile) || dataFile.includes('%')) throw new NiftiError('UNSUPPORTED_ENCODING', 'ElementDataFile: list / pattern');
        const path = siblingPath(dataFile, ctx.filename);
        const sibling = await fetchBytes(ctx.siblingUrl(path), { signal: ctx.signal, optional: true });
        if (!sibling) throw new NiftiError('MISSING_DATA', path);
        region = sibling;
    }

    let body: Uint8Array;
    if (compressed) {
        body = unzlibCapped(region, need);
    } else {
        const skip = Number(fields.get('headersize') ?? 0);
        body = skip === -1 ? region.subarray(Math.max(0, region.length - need)) : region.subarray(Math.max(0, skip));
    }
    if (body.length < need) throw new NiftiError('TRUNCATED', `${body.length} < ${need}`);
    const { data, converted } = decodeSamples(spec.type, spec.littleEndian, body.subarray(0, need));
    const vol = rawToVolume(spec, data, converted);
    const keys: [string, string][] = [
        ['ObjectType', 'objecttype'], ['ElementType', 'elementtype'], ['CompressedData', 'compresseddata'],
        ['AnatomicalOrientation', 'anatomicalorientation'], ['ElementDataFile', 'elementdatafile'],
    ];
    const info = keys.flatMap(([label, k]): [string, string][] => (fields.get(k) ? [[label, fields.get(k)!]] : []));
    return { vol, format: 'MetaImage', info };
}
