// NRRD (.nrrd, with the data in the file) and its detached header (.nhdr,
// `data file:` names a file next to it). http://teem.sourceforge.net/nrrd/format.html
//
// Encodings: raw, gzip, bzip2, ascii, hex.

import { bunzip2 } from '../dataModel/bzip2';
import { AbortedError, gunzipCapped } from './gzip';
import { NiftiError } from './niftiParser';
import {
    SCALAR_TYPES, decodeSamples, fetchBytes, headerText, parseAsciiSamples, rawToVolume, sampleBytes, siblingPath,
    type MedContext, type MedVolume, type RawSpec, type ScalarType,
} from './rawVolume';

const TYPE_NAMES: Record<string, ScalarType> = {
    'signed char': SCALAR_TYPES.int8, int8: SCALAR_TYPES.int8, int8_t: SCALAR_TYPES.int8,
    'uchar': SCALAR_TYPES.uint8, 'unsigned char': SCALAR_TYPES.uint8, uint8: SCALAR_TYPES.uint8, uint8_t: SCALAR_TYPES.uint8,
    short: SCALAR_TYPES.int16, 'short int': SCALAR_TYPES.int16, 'signed short': SCALAR_TYPES.int16, 'signed short int': SCALAR_TYPES.int16,
    int16: SCALAR_TYPES.int16, int16_t: SCALAR_TYPES.int16,
    ushort: SCALAR_TYPES.uint16, 'unsigned short': SCALAR_TYPES.uint16, 'unsigned short int': SCALAR_TYPES.uint16,
    uint16: SCALAR_TYPES.uint16, uint16_t: SCALAR_TYPES.uint16,
    int: SCALAR_TYPES.int32, 'signed int': SCALAR_TYPES.int32, int32: SCALAR_TYPES.int32, int32_t: SCALAR_TYPES.int32,
    uint: SCALAR_TYPES.uint32, 'unsigned int': SCALAR_TYPES.uint32, uint32: SCALAR_TYPES.uint32, uint32_t: SCALAR_TYPES.uint32,
    longlong: SCALAR_TYPES.int64, 'long long': SCALAR_TYPES.int64, 'long long int': SCALAR_TYPES.int64,
    'signed long long': SCALAR_TYPES.int64, 'signed long long int': SCALAR_TYPES.int64, int64: SCALAR_TYPES.int64, int64_t: SCALAR_TYPES.int64,
    ulonglong: SCALAR_TYPES.uint64, 'unsigned long long': SCALAR_TYPES.uint64, 'unsigned long long int': SCALAR_TYPES.uint64,
    uint64: SCALAR_TYPES.uint64, uint64_t: SCALAR_TYPES.uint64,
    float: SCALAR_TYPES.float32, double: SCALAR_TYPES.float64,
};

/** Kinds that name something other than a place in space. */
const SPATIAL_KINDS = new Set(['domain', 'space', 'stub', 'scalar', '']);

interface NrrdHeader {
    fields: Map<string, string>;
    /** Where the attached data starts (the end of the blank line), or the length for a header-only file. */
    dataStart: number;
}

/** `NRRD000x`, then `key: value` lines up to a blank line. */
function parseNrrdHeader(bytes: Uint8Array): NrrdHeader {
    const head = bytes.subarray(0, Math.min(bytes.length, 1 << 20));
    let end = head.length;
    let dataStart = head.length;
    for (let i = 0; i + 1 < head.length; i++) {
        if (head[i] === 10 && head[i + 1] === 10) { end = i; dataStart = i + 2; break; }
        if (head[i] === 13 && head[i + 1] === 10 && head[i + 2] === 13 && head[i + 3] === 10) { end = i; dataStart = i + 4; break; }
    }
    const text = headerText(head.subarray(0, end));
    const lines = text.split(/\r\n|\n/);
    if (!/^NRRD\d{4}/.test(lines[0] ?? '')) throw new NiftiError('NOT_NIFTI', 'NRRD magic');
    const fields = new Map<string, string>();
    for (const line of lines.slice(1)) {
        if (!line || line.startsWith('#')) continue;
        const m = /^([^:=]+?):\s*(.*)$/.exec(line);
        if (m && !m[2].startsWith('=')) fields.set(m[1].trim().toLowerCase(), m[2].trim());
    }
    return { fields, dataStart };
}

const nums = (s: string | undefined): number[] => (s ? s.split(/[\s,]+/).filter(Boolean).map(Number) : []);

/** `(1,0,0) none (0,1,0)` as vectors, null for `none`. */
const vectors = (s: string | undefined): (number[] | null)[] =>
    [...(s ?? '').matchAll(/\(([^)]*)\)|\bnone\b/g)].map(m => (m[1] === undefined ? null : nums(m[1])));

/** `left-posterior-superior`, `LPS`, `RAS-time` as the signs that turn them into RAS. */
function spaceSigns(space: string | undefined): [number, number, number] {
    const s = (space ?? '').toLowerCase().replace(/-time$/, '');
    const abbr = /^([rl])([ap])([si])$/.exec(s);
    const words = abbr ? [abbr[1] === 'r' ? 'right' : 'left', abbr[2] === 'a' ? 'anterior' : 'posterior', abbr[3] === 's' ? 'superior' : 'inferior'] : s.split('-');
    return [words[0] === 'left' ? -1 : 1, words[1] === 'posterior' ? -1 : 1, words[2] === 'inferior' ? -1 : 1];
}

const padVec = (v: number[]): number[] => [v[0] ?? 0, v[1] ?? 0, v[2] ?? 0];

const unitCode = (units: string | undefined): number => {
    const u = (units ?? '').replace(/"/g, '').trim().split(/\s+/)[0]?.toLowerCase() ?? '';
    return u === 'm' ? 1 : u === 'um' || u === 'µm' || u === 'microns' ? 3 : 2;
};

function nrrdSpec(f: Map<string, string>): RawSpec {
    const typeName = (f.get('type') ?? '').toLowerCase();
    const type = TYPE_NAMES[typeName];
    if (!type) throw new NiftiError('UNSUPPORTED_DTYPE', typeName || '?');
    const dimension = Number(f.get('dimension'));
    const sizes = nums(f.get('sizes'));
    if (!(dimension >= 1 && dimension <= 8) || sizes.length !== dimension) throw new NiftiError('BAD_DIMS', `dimension ${f.get('dimension')} sizes ${f.get('sizes')}`);
    const dirs = vectors(f.get('space directions'));
    const kinds = (f.get('kinds') ?? '').split(/\s+/).filter(Boolean).map(k => k.toLowerCase());
    const spatial = sizes.map((_, i) => (dirs.length === dimension ? dirs[i] !== null : true) && SPATIAL_KINDS.has(kinds[i] ?? ''));
    const spacings = nums(f.get('spacings'));
    const oriented = dirs.length === dimension;
    const endian = (f.get('endian') ?? 'little').toLowerCase();
    return {
        type,
        littleEndian: endian !== 'big',
        sizes,
        spatial,
        directions: sizes.map((_, i) => (oriented && dirs[i] ? padVec(dirs[i]) : null)),
        spacing: sizes.map((_, i) => (spacings[i] > 0 ? spacings[i] : 1)),
        origin: padVec(vectors(f.get('space origin'))[0] ?? []),
        signs: oriented ? spaceSigns(f.get('space')) : [1, 1, 1],
        oriented,
        unit: unitCode(f.get('space units')),
    };
}

/** The stored samples out of `region` (what follows the header, or the data file), by `encoding`. */
async function decodeRegion(f: Map<string, string>, spec: RawSpec, region: Uint8Array, ctx: MedContext) {
    const encoding = (f.get('encoding') ?? 'raw').toLowerCase();
    const need = sampleBytes(spec);
    const count = need / spec.type.bytes;
    let at = 0;
    for (let n = Number(f.get('line skip') ?? f.get('lineskip') ?? 0); n > 0 && at < region.length; n--) {
        while (at < region.length && region[at] !== 10) at++;
        at++;
    }
    const byteSkip = Number(f.get('byte skip') ?? f.get('byteskip') ?? 0);
    if (byteSkip > 0) at += byteSkip;
    let body = region.subarray(Math.min(at, region.length));

    switch (encoding) {
        case 'raw':
            if (byteSkip === -1) body = region.subarray(Math.max(0, region.length - need));
            break;
        case 'gzip': case 'gz':
            body = await gunzipCapped(body, { limit: need, isCancelled: () => ctx.signal.aborted });
            break;
        case 'bzip2': case 'bz2':
            try {
                body = bunzip2(body, need);
            } catch (e) {
                throw new NiftiError('UNSUPPORTED_ENCODING', e instanceof Error ? e.message : 'bzip2');
            }
            break;
        case 'ascii': case 'txt': case 'text': {
            const data = parseAsciiSamples(headerText(body), count);
            return { data, converted: spec.type.bytes === 8 };
        }
        case 'hex': {
            const hex = headerText(body).replace(/[^0-9a-fA-F]/g, '');
            const out = new Uint8Array(Math.min(need, hex.length >> 1));
            for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
            body = out;
            break;
        }
        default: throw new NiftiError('UNSUPPORTED_ENCODING', encoding);
    }
    if (body.length < need) throw new NiftiError('TRUNCATED', `${body.length} < ${need}`);
    return decodeSamples(spec.type, spec.littleEndian, body.subarray(0, need));
}

export async function loadNrrd(ctx: MedContext): Promise<MedVolume> {
    const bytes = (await fetchBytes(ctx.contentUrl, { signal: ctx.signal }))!;
    if (ctx.signal.aborted) throw new AbortedError();
    const { fields, dataStart } = parseNrrdHeader(bytes);
    const spec = nrrdSpec(fields);
    const dataFile = fields.get('data file') ?? fields.get('datafile');
    let region: Uint8Array;
    if (dataFile) {
        if (/^LIST\b/i.test(dataFile) || /\s\d+\s+\d+\s+-?\d+/.test(dataFile) || dataFile.includes('%')) {
            throw new NiftiError('UNSUPPORTED_ENCODING', 'data file: list / pattern');
        }
        const path = siblingPath(dataFile, ctx.filename);
        const sibling = await fetchBytes(ctx.siblingUrl(path), { signal: ctx.signal, optional: true });
        if (!sibling) throw new NiftiError('MISSING_DATA', path);
        region = sibling;
    } else {
        region = bytes.subarray(dataStart);
    }
    const { data, converted } = await decodeRegion(fields, spec, region, ctx);
    const vol = rawToVolume(spec, data, converted);
    const keys = ['space', 'encoding', 'kinds', 'content', 'space units', 'endian'];
    const info = keys.flatMap((k): [string, string][] => (fields.has(k) && fields.get(k) ? [[k, fields.get(k)!]] : []));
    return { vol, format: 'NRRD', info };
}
