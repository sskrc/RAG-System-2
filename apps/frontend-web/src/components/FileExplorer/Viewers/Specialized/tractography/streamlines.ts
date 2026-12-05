// Streamline files: TrackVis .trk (a 1000-byte header, then per streamline a
// point count, its points and scalars, its properties) and MRtrix .tck (a text
// header, then float triplets, a NaN triplet after each streamline and an
// infinite one at the end).
//
// Pure: bytes in, one flat point array and the start of each streamline out.

export type TractErrorCode = 'NOT_TRACT' | 'TRUNCATED' | 'BAD_HEADER' | 'UNSUPPORTED';

export class TractError extends Error {
    readonly code: TractErrorCode;
    readonly detail?: string;
    constructor(code: TractErrorCode, detail?: string) {
        super(detail ? `${code}: ${detail}` : code);
        this.code = code;
        this.detail = detail;
    }
}

export interface Tractogram {
    format: 'TrackVis' | 'MRtrix';
    /** x, y, z of every point of every streamline, in mm (RAS when the file says how to get there). */
    points: Float32Array;
    /** Streamline i is points `starts[i]` to `starts[i + 1]` (indices of points, not of numbers). */
    starts: Uint32Array;
    /** The count the header states, 0 when it does not. */
    declared: number;
    /** The file ended inside a streamline, or the read stopped at the size limit. */
    truncated: boolean;
    /** Header fields worth showing. */
    info: [string, string][];
    /** The points are in the scanner's RAS mm (not the file's own voxel-mm frame). */
    world: boolean;
}

/** Points kept; a file with more is read as far as this and marked truncated. */
const MAX_POINTS = 20_000_000;

class PointSink {
    private buf = new Float32Array(3 * 1024);
    n = 0;
    private starts: number[] = [0];

    push(x: number, y: number, z: number) {
        if (3 * (this.n + 1) > this.buf.length) {
            const next = new Float32Array(this.buf.length * 2);
            next.set(this.buf);
            this.buf = next;
        }
        const o = 3 * this.n++;
        this.buf[o] = x; this.buf[o + 1] = y; this.buf[o + 2] = z;
    }

    endLine() {
        // A streamline of one point draws nothing; it is dropped.
        if (this.n - this.starts[this.starts.length - 1] < 2) this.n = this.starts[this.starts.length - 1];
        else this.starts.push(this.n);
    }

    get lines() { return this.starts.length - 1; }
    get full() { return this.n >= MAX_POINTS; }
    /** Drops the point of a streamline that was cut off. */
    cut() { this.n = this.starts[this.starts.length - 1]; }
    done() { return { points: this.buf.slice(0, 3 * this.n), starts: Uint32Array.from(this.starts) }; }
}

const ascii = (b: Uint8Array, off: number, len: number): string => {
    let s = '';
    for (let i = 0; i < len && b[off + i] !== 0; i++) s += String.fromCharCode(b[off + i]);
    return s.trim();
};

export function parseTrk(bytes: Uint8Array, truncatedInput: boolean): Tractogram {
    if (bytes.length < 1000 || ascii(bytes, 0, 5) !== 'TRACK') throw new TractError('NOT_TRACT', 'TRACK');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const le = dv.getInt32(996, true) === 1000;
    if (!le && dv.getInt32(996, false) !== 1000) throw new TractError('BAD_HEADER', 'hdr_size');
    const version = dv.getInt32(992, le);
    const dim = [0, 1, 2].map(i => dv.getInt16(6 + 2 * i, le));
    const vs = [0, 1, 2].map(i => dv.getFloat32(12 + 4 * i, le));
    const nScalars = Math.max(0, Math.min(10, dv.getInt16(36, le)));
    const nProps = Math.max(0, Math.min(10, dv.getInt16(238, le)));
    const names = (base: number, n: number) => Array.from({ length: n }, (_, i) => ascii(bytes, base + 20 * i, 20)).filter(Boolean);
    const m = Array.from({ length: 16 }, (_, i) => dv.getFloat32(440 + 4 * i, le));
    // Version 2 stores the voxel-to-RAS matrix; points are voxel coordinates times the voxel size, from a voxel corner.
    const hasAffine = version >= 2 && m[15] === 1 && m.slice(0, 12).some(v => v !== 0) && vs.every(v => v > 0);
    const declared = dv.getInt32(988, le);

    const sink = new PointSink();
    const stride = 3 + nScalars;
    let at = 1000;
    let truncated = truncatedInput;
    while (at + 4 <= bytes.length && !sink.full) {
        const n = dv.getInt32(at, le);
        const size = 4 + 4 * (n * stride + nProps);
        if (n < 0 || at + size > bytes.length) { truncated = true; break; }
        for (let i = 0; i < n; i++) {
            const o = at + 4 + 4 * i * stride;
            const x = dv.getFloat32(o, le), y = dv.getFloat32(o + 4, le), z = dv.getFloat32(o + 8, le);
            if (hasAffine) {
                const a = x / vs[0] - 0.5, b = y / vs[1] - 0.5, c = z / vs[2] - 0.5;
                sink.push(m[0] * a + m[1] * b + m[2] * c + m[3], m[4] * a + m[5] * b + m[6] * c + m[7], m[8] * a + m[9] * b + m[10] * c + m[11]);
            } else {
                sink.push(x, y, z);
            }
        }
        sink.endLine();
        at += size;
    }
    if (sink.full) truncated = true;
    const order = ascii(bytes, 948, 4);
    const info: [string, string][] = [
        ['version', String(version)],
        ['dim', dim.join(' × ')],
        ['voxel_size', vs.map(v => +v.toFixed(4)).join(' × ')],
        ['voxel_order', order],
    ];
    const scalarNames = names(38, nScalars), propNames = names(240, nProps);
    if (scalarNames.length) info.push(['scalars', scalarNames.join(', ')]);
    if (propNames.length) info.push(['properties', propNames.join(', ')]);
    return { format: 'TrackVis', ...sink.done(), declared: Math.max(0, declared), truncated, info, world: hasAffine };
}

export function parseTck(bytes: Uint8Array, truncatedInput: boolean): Tractogram {
    const head = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 1 << 16)));
    if (!head.startsWith('mrtrix tracks')) throw new TractError('NOT_TRACT', 'mrtrix tracks');
    const endAt = head.search(/\nEND\r?\n/);
    if (endAt < 0) throw new TractError('BAD_HEADER', 'END');
    const fields = new Map<string, string>();
    const info: [string, string][] = [];
    for (const line of head.slice(0, endAt).split('\n').slice(1)) {
        const c = line.indexOf(':');
        if (c < 0) continue;
        const k = line.slice(0, c).trim(), v = line.slice(c + 1).trim();
        fields.set(k.toLowerCase(), v);
        if (!['file', 'datatype'].includes(k.toLowerCase())) info.push([k, v]);
    }
    const datatype = (fields.get('datatype') ?? 'Float32LE').toLowerCase();
    const wide = datatype.startsWith('float64');
    if (!wide && !datatype.startsWith('float32')) throw new TractError('UNSUPPORTED', fields.get('datatype'));
    const le = !datatype.endsWith('be');
    const offset = Number((fields.get('file') ?? '').split(/\s+/)[1]);
    if (!(offset > 0)) throw new TractError('BAD_HEADER', 'file');
    info.unshift(['datatype', fields.get('datatype') ?? 'Float32LE']);

    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const size = wide ? 8 : 4;
    const sink = new PointSink();
    let truncated = truncatedInput;
    let at = offset;
    let ended = false;
    const read = (o: number) => (wide ? dv.getFloat64(o, le) : dv.getFloat32(o, le));
    while (at + 3 * size <= bytes.length && !sink.full) {
        const x = read(at), y = read(at + size), z = read(at + 2 * size);
        at += 3 * size;
        if (Number.isNaN(x)) { sink.endLine(); continue; }
        if (!Number.isFinite(x)) { ended = true; break; }
        sink.push(x, y, z);
    }
    if (sink.n && !ended) { sink.cut(); truncated = true; }
    if (sink.full) truncated = true;
    return { format: 'MRtrix', ...sink.done(), declared: Math.max(0, Number(fields.get('count')) || 0), truncated, info, world: true };
}
