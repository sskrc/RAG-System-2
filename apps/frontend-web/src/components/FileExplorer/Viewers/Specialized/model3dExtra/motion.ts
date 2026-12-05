/**
 * What the motion-capture viewer draws, whatever the file: a set of points
 * (the joints of a skeleton, or the markers of a C3D) that move from frame to
 * frame, and the lines that join some of them. Each parser (bvh.ts,
 * acclaim.ts, c3d.ts) turns its bytes into one of these.
 */

export type InfoRow = [label: string, value: string];

export interface MotionData {
    format: string;
    /** The file's up axis: BVH and Acclaim are y-up, C3D is z-up. */
    up: 'y' | 'z';
    frames: number;
    /** Frames per second. */
    fps: number;
    pointCount: number;
    /** Pairs of point indices to join with a line. */
    lines: Uint32Array;
    info: InfoRow[];
    notes: string[];
    /** Writes the positions of frame `frame` (x, y, z per point) into `out`; a point not seen is NaN. */
    fill(frame: number, out: Float32Array): void;
}

export class MotionError extends Error {}

/** A row-major 3x3 matrix. */
export type Mat3 = [number, number, number, number, number, number, number, number, number];

export const IDENTITY: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export function mat3Mul(a: Mat3, b: Mat3): Mat3 {
    const out = new Array<number>(9) as Mat3;
    for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 3; c++) {
            out[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
        }
    }
    return out;
}

export function mat3Transpose(a: Mat3): Mat3 {
    return [a[0], a[3], a[6], a[1], a[4], a[7], a[2], a[5], a[8]];
}

/** The matrix `m` applied to the column vector (x, y, z), written to `out[at..at+2]`. */
export function mat3Apply(m: Mat3, x: number, y: number, z: number, out: ArrayLike<number> & { [i: number]: number }, at: number): void {
    out[at] = m[0] * x + m[1] * y + m[2] * z;
    out[at + 1] = m[3] * x + m[4] * y + m[5] * z;
    out[at + 2] = m[6] * x + m[7] * y + m[8] * z;
}

/** Rotation about an axis by `rad` radians (right-handed). */
export function rotation(axis: 'x' | 'y' | 'z', rad: number): Mat3 {
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    if (axis === 'x') return [1, 0, 0, 0, c, -s, 0, s, c];
    if (axis === 'y') return [c, 0, s, 0, 1, 0, -s, 0, c];
    return [c, -s, 0, s, c, 0, 0, 0, 1];
}

/** Evenly spaced frame numbers, at most `count`, for measuring the extent of a clip. */
export function sampleFrames(frames: number, count: number): number[] {
    if (frames <= count) return Array.from({ length: frames }, (_, i) => i);
    return Array.from({ length: count }, (_, i) => Math.round((i * (frames - 1)) / (count - 1)));
}

export const formatSeconds = (s: number): string => `${s.toFixed(2)} s`;
