/**
 * C3D (c3d.org): a binary file of 512-byte blocks. Block 1 is the header
 * (where the parameters are, the frame counts, where the data starts), the
 * parameter section holds named groups and parameters (POINT:LABELS,
 * POINT:SCALE, ANALOG:LABELS, ...), and the data follows frame by frame: four
 * numbers per 3D point (x, y, z, residual), then the analog samples. Numbers are
 * Intel (little-endian), DEC (little-endian with the old VAX float) or MIPS
 * (big-endian), as the processor byte of the parameter section says; a negative
 * POINT:SCALE means the data is float32, a positive one that it is int16.
 */
import { boundedCount } from '../../Common/parseLimits';
import { MotionError, formatSeconds, type InfoRow, type MotionData } from './motion';
import type { MotionTable } from './opensim';

const BLOCK = 512;
const MAX_POINTS = 4096;
const MAX_FRAMES = 500_000;
const MAX_VALUES = 40_000_000;

type Processor = 'intel' | 'dec' | 'mips';

interface Param {
    type: number;
    dims: number[];
    data: number;
}

interface Reader {
    view: DataView;
    bytes: Uint8Array;
    processor: Processor;
    u16(at: number): number;
    i16(at: number): number;
    f32(at: number): number;
}

function makeReader(bytes: Uint8Array, processor: Processor): Reader {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const little = processor !== 'mips';
    return {
        view, bytes, processor,
        u16: (at) => view.getUint16(at, little),
        i16: (at) => view.getInt16(at, little),
        f32: (at) => {
            if (processor !== 'dec') return view.getFloat32(at, little);
            // The DEC float: two little-endian words, the sign, exponent and top of the
            // mantissa first; the exponent is biased by one more, so the value is a quarter.
            const bits = ((view.getUint16(at, true) << 16) | view.getUint16(at + 2, true)) >>> 0;
            const scratch = new DataView(new ArrayBuffer(4));
            scratch.setUint32(0, bits);
            return scratch.getFloat32(0) / 4;
        },
    };
}

const text = (bytes: Uint8Array, at: number, length: number) =>
    new TextDecoder('latin1').decode(bytes.subarray(at, at + length)).replace(/[\0\s]+$/, '').trim();

interface Parameters {
    get(group: string, name: string): Param | undefined;
}

function readParameters(r: Reader, start: number): Parameters {
    const groups = new Map<number, string>();
    const params = new Map<string, Param>();
    let at = start + 4;
    for (let guard = 0; guard < 20_000 && at + 2 < r.bytes.length; guard++) {
        const nameLength = r.view.getInt8(at);
        const groupId = r.view.getInt8(at + 1);
        if (nameLength === 0) break;
        const len = Math.abs(nameLength);
        const name = text(r.bytes, at + 2, len).toUpperCase();
        const nextAt = at + 2 + len;
        const next = r.i16(nextAt);
        if (groupId < 0) {
            groups.set(-groupId, name);
        } else {
            const type = r.view.getInt8(nextAt + 2);
            const dimCount = r.bytes[nextAt + 3];
            const dims: number[] = [];
            for (let i = 0; i < dimCount; i++) dims.push(r.bytes[nextAt + 4 + i]);
            params.set(`${groups.get(groupId) ?? groupId}:${name}`, { type, dims, data: nextAt + 4 + dimCount });
        }
        if (next === 0) break;
        at = nextAt + next;
    }
    return { get: (group, name) => params.get(`${group}:${name}`) };
}

const count = (p: Param) => p.dims.reduce((a, b) => a * b, 1);

function numbers(r: Reader, p: Param | undefined): number[] {
    if (!p) return [];
    const n = Math.min(count(p), 100_000);
    const out: number[] = [];
    for (let i = 0; i < n; i++) {
        if (p.type === 1) out.push(r.view.getInt8(p.data + i));
        else if (p.type === 2) out.push(r.i16(p.data + i * 2));
        else if (p.type === 4) out.push(r.f32(p.data + i * 4));
        else return [];
    }
    return out;
}

function strings(r: Reader, p: Param | undefined): string[] {
    if (!p || p.type !== -1 || p.dims.length < 2) return [];
    const [width, ...rest] = p.dims;
    const n = Math.min(rest.reduce((a, b) => a * b, 1), 10_000);
    return Array.from({ length: n }, (_, i) => text(r.bytes, p.data + i * width, width));
}

export interface C3dFile {
    motion: MotionData;
    analogLabels: string[];
    /** The analog channels (force plates, EMG) as curves over time, or null when the file has none. */
    analog: MotionTable | null;
}

export function parseC3d(bytes: Uint8Array): C3dFile {
    if (bytes.length < BLOCK * 2 || bytes[1] !== 0x50) throw new MotionError('not a C3D file');
    const parameterStart = (bytes[0] - 1) * BLOCK;
    if (parameterStart < BLOCK || parameterStart + 4 > bytes.length) throw new MotionError('bad parameter block');
    const processorByte = bytes[parameterStart + 3];
    const processor: Processor = processorByte === 85 ? 'dec' : processorByte === 86 ? 'mips' : 'intel';
    if (processorByte < 84 || processorByte > 86) throw new MotionError(`unknown processor type ${processorByte}`);
    const r = makeReader(bytes, processor);
    const params = readParameters(r, parameterStart);

    const headerPoints = r.u16(2);
    const headerFirst = r.u16(6);
    const headerLast = r.u16(8);
    const headerRate = r.f32(20);
    const dataStart = (r.u16(16) - 1) * BLOCK;

    const pointCount = Math.min(numbers(r, params.get('POINT', 'USED'))[0] ?? headerPoints, MAX_POINTS);
    const rateParam = numbers(r, params.get('POINT', 'RATE'))[0];
    const fps = rateParam && rateParam > 0 ? rateParam : headerRate > 0 ? headerRate : 100;
    const scaleParam = numbers(r, params.get('POINT', 'SCALE'))[0] ?? -1;
    const isFloat = scaleParam < 0;
    const wordBytes = isFloat ? 4 : 2;
    const labels = strings(r, params.get('POINT', 'LABELS'));
    const units = strings(r, params.get('POINT', 'UNITS'))[0] ?? (params.get('POINT', 'UNITS') ? text(bytes, params.get('POINT', 'UNITS')!.data, 4) : '');

    const analogChannels = Math.min(numbers(r, params.get('ANALOG', 'USED'))[0] ?? 0, 1024);
    const analogRate = numbers(r, params.get('ANALOG', 'RATE'))[0] ?? 0;
    const perFrame = analogChannels > 0 && analogRate > 0 && fps > 0 ? Math.max(1, Math.round(analogRate / fps)) : 0;
    const analogLabels = strings(r, params.get('ANALOG', 'LABELS')).slice(0, analogChannels);

    // POINT:FRAMES is a 16-bit count (65535 when there are more); the header's last frame says as much.
    const framesParam = numbers(r, params.get('POINT', 'FRAMES'))[0];
    const longFrames = numbers(r, params.get('POINT', 'LONG_FRAMES'))[0];
    const declared = longFrames && longFrames > 0 ? longFrames : framesParam && framesParam > 0 ? framesParam : headerLast - headerFirst + 1;
    const frameWords = pointCount * 4 + analogChannels * perFrame;
    const available = Math.floor((bytes.length - dataStart) / (frameWords * wordBytes));
    const frames = boundedCount(declared, available, Math.min(MAX_FRAMES, Math.floor(MAX_VALUES / Math.max(pointCount * 3, 1))));
    if (pointCount < 1 || frames < 1) throw new MotionError('no 3D points');

    const unitScale = isFloat ? 1 : scaleParam;
    const positions = new Float32Array(frames * pointCount * 3);
    const word = (at: number) => (isFloat ? r.f32(at) : r.i16(at));
    for (let f = 0; f < frames; f++) {
        const base = dataStart + f * frameWords * wordBytes;
        for (let p = 0; p < pointCount; p++) {
            const at = base + p * 4 * wordBytes;
            const out = (f * pointCount + p) * 3;
            // The fourth word is the residual: negative (float) or -1 in the low byte pair (int) means "not seen".
            const residual = word(at + 3 * wordBytes);
            const x = word(at) * unitScale;
            const y = word(at + wordBytes) * unitScale;
            const z = word(at + 2 * wordBytes) * unitScale;
            const missing = residual < 0 || (x === 0 && y === 0 && z === 0) || !Number.isFinite(x + y + z);
            positions[out] = missing ? NaN : x;
            positions[out + 1] = missing ? NaN : y;
            positions[out + 2] = missing ? NaN : z;
        }
    }

    // Analog samples follow the points in each frame: per analog sample, one value for every channel.
    let analog: MotionTable | null = null;
    if (perFrame > 0) {
        const rows = frames * perFrame;
        const offsets = numbers(r, params.get('ANALOG', 'OFFSET'));
        const scales = numbers(r, params.get('ANALOG', 'SCALE'));
        const genScale = numbers(r, params.get('ANALOG', 'GEN_SCALE'))[0] ?? 1;
        const channels = Math.min(analogChannels, Math.max(1, Math.floor(MAX_VALUES / Math.max(rows, 1))));
        const data = Array.from({ length: channels }, () => new Float32Array(rows));
        for (let f = 0; f < frames; f++) {
            const base = dataStart + (f * frameWords + pointCount * 4) * wordBytes;
            for (let s = 0; s < perFrame; s++) {
                for (let c = 0; c < channels; c++) {
                    const raw = word(base + (s * analogChannels + c) * wordBytes);
                    data[c][f * perFrame + s] = (raw - (offsets[c] ?? 0)) * (scales[c] ?? 1) * genScale;
                }
            }
        }
        const time = new Float64Array(rows);
        for (let i = 0; i < rows; i++) time[i] = i / analogRate;
        analog = {
            name: '', inDegrees: null, time, timeLabel: 's', names: Array.from({ length: channels }, (_, c) => analogLabels[c] || `ch${c + 1}`),
            data, rows, skipped: 0, cappedRows: false, cappedColumns: channels < analogChannels,
        };
    }

    const info: InfoRow[] = [
        ['markers', String(pointCount)],
        ['frames', String(frames)],
        ['rate', `${fps.toFixed(2)} fps`],
        ['duration', formatSeconds(frames / fps)],
        ['dataFormat', `${isFloat ? 'float32' : 'int16'} / ${processor.toUpperCase()}`],
    ];
    if (units) info.push(['units', units]);
    if (analogChannels > 0) info.push(['analog', `${analogChannels} ch @ ${analogRate} Hz${analogLabels.length ? `: ${analogLabels.slice(0, 8).join(', ')}${analogLabels.length > 8 ? ', ...' : ''}` : ''}`]);
    if (labels.length > 0) info.push(['labels', `${labels.slice(0, 12).join(', ')}${labels.length > 12 ? ', ...' : ''}`]);

    return {
        analogLabels,
        analog,
        motion: {
            format: 'C3D',
            up: 'z',
            frames,
            fps,
            pointCount,
            lines: new Uint32Array(0),
            info,
            notes: frames < declared ? ['truncated'] : [],
            fill: (frame, out) => {
                const f = Math.min(Math.max(frame, 0), frames - 1);
                out.set(positions.subarray(f * pointCount * 3, (f + 1) * pointCount * 3));
            },
        },
    };
}
