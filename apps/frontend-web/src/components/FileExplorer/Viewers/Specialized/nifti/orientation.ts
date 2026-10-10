import type { NiftiHeader, NiftiVolume } from './niftiParser';

// Voxel → world (RAS+ mm) affine, the closest orthogonal orientation, and the
// geometry of the three standard views.
//
// The volume is never resampled: an oblique acquisition is shown on its voxel
// grid in the nearest standard orientation (what FSLeyes / ITK-SNAP call
// "display space = voxel"). World coordinates in the readout still come from
// the full affine, so they are exact.

/** Row-major 3×4: world = M · [i j k 1]. */
export type Affine = [number[], number[], number[]];

export type AffineSource = 'sform' | 'qform' | 'pixdim';

const posOr1 = (v: number) => (Number.isFinite(v) && v > 0 ? v : Number.isFinite(v) && v < 0 ? -v : 1);

/** Quaternion (qform) affine, exactly as nifti1_io's quatern_to_mat44. */
export function qformAffine(h: NiftiHeader): Affine {
    const [b, c, d] = h.quatern;
    let a = 1 - (b * b + c * c + d * d);
    if (a < 1e-7) {
        // b, c, d are a 180° rotation: normalise and set a = 0.
        const s = 1 / Math.sqrt(b * b + c * c + d * d);
        return qmat(0, b * s, c * s, d * s, h);
    }
    a = Math.sqrt(a);
    return qmat(a, b, c, d, h);
}

function qmat(a: number, b: number, c: number, d: number, h: NiftiHeader): Affine {
    const dx = posOr1(h.pixdim[1]), dy = posOr1(h.pixdim[2]);
    let dz = posOr1(h.pixdim[3]);
    if (h.pixdim[0] < 0) dz = -dz; // qfac
    const R = [
        [a * a + b * b - c * c - d * d, 2 * (b * c - a * d), 2 * (b * d + a * c)],
        [2 * (b * c + a * d), a * a + c * c - b * b - d * d, 2 * (c * d - a * b)],
        [2 * (b * d - a * c), 2 * (c * d + a * b), a * a + d * d - c * c - b * b],
    ];
    const [ox, oy, oz] = h.qoffset;
    return [
        [R[0][0] * dx, R[0][1] * dy, R[0][2] * dz, ox],
        [R[1][0] * dx, R[1][1] * dy, R[1][2] * dz, oy],
        [R[2][0] * dx, R[2][1] * dy, R[2][2] * dz, oz],
    ];
}

const finiteMatrix = (m: number[][]) => m.every(r => r.every(Number.isFinite));
const det3 = (m: number[][]) =>
    m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1])
    - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
    + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);

/** sform when sform_code > 0, else qform when qform_code > 0, else pixdim scaling. */
export function voxelToWorld(h: NiftiHeader): { affine: Affine; source: AffineSource } {
    if (h.sformCode > 0) {
        const m = h.srow.map(r => r.slice(0, 4)) as Affine;
        if (finiteMatrix(m) && Math.abs(det3(m)) > 1e-12) return { affine: m, source: 'sform' };
    }
    if (h.qformCode > 0) {
        const m = qformAffine(h);
        if (finiteMatrix(m)) return { affine: m, source: 'qform' };
    }
    return {
        affine: [
            [posOr1(h.pixdim[1]), 0, 0, 0],
            [0, posOr1(h.pixdim[2]), 0, 0],
            [0, 0, posOr1(h.pixdim[3]), 0],
        ],
        source: 'pixdim',
    };
}

export function applyAffine(m: Affine, i: number, j: number, k: number): [number, number, number] {
    return [
        m[0][0] * i + m[0][1] * j + m[0][2] * k + m[0][3],
        m[1][0] * i + m[1][1] * j + m[1][2] * k + m[1][3],
        m[2][0] * i + m[2][1] * j + m[2][2] * k + m[2][3],
    ];
}

/** Length in world units of one step along each voxel axis. */
export function voxelSpacing(m: Affine): [number, number, number] {
    return [0, 1, 2].map(c => Math.hypot(m[0][c], m[1][c], m[2][c]) || 1) as [number, number, number];
}

/**
 * The closest orthogonal orientation.
 *   axisOf[w]  voxel axis (0 i, 1 j, 2 k) that runs along world axis w (0 x R, 1 y A, 2 z S)
 *   flip[w]    true when increasing that voxel index moves towards −w (L / P / I)
 * Greedy on the largest |cosine| of the direction cosines, so an oblique
 * matrix still yields a permutation.
 */
export interface Orientation {
    axisOf: [number, number, number];
    flip: [boolean, boolean, boolean];
    /** nibabel-style axis codes of the voxel axes, e.g. "RAS", "LPI". */
    code: string;
    /** Largest angle (degrees) between a voxel axis and its world axis. */
    obliqueDeg: number;
}

const POS = ['R', 'A', 'S'];
const NEG = ['L', 'P', 'I'];

export function orientationOf(m: Affine): Orientation {
    const sp = voxelSpacing(m);
    const cos = [0, 1, 2].map(w => [0, 1, 2].map(v => m[w][v] / sp[v]));
    const usedW = [false, false, false], usedV = [false, false, false];
    const axisOf: [number, number, number] = [0, 1, 2];
    const flip: [boolean, boolean, boolean] = [false, false, false];
    let minCos = 1;
    for (let n = 0; n < 3; n++) {
        let best = -1, bw = 0, bv = 0;
        for (let w = 0; w < 3; w++) {
            if (usedW[w]) continue;
            for (let v = 0; v < 3; v++) {
                if (usedV[v]) continue;
                const a = Math.abs(cos[w][v]);
                if (a > best) { best = a; bw = w; bv = v; }
            }
        }
        usedW[bw] = true; usedV[bv] = true;
        axisOf[bw] = bv;
        flip[bw] = cos[bw][bv] < 0;
        minCos = Math.min(minCos, best);
    }
    let code = '';
    for (let v = 0; v < 3; v++) {
        const w = axisOf.indexOf(v);
        code += flip[w] ? NEG[w] : POS[w];
    }
    const obliqueDeg = (Math.acos(Math.min(1, Math.max(-1, minCos))) * 180) / Math.PI;
    return { axisOf, flip, code, obliqueDeg };
}

export type ViewName = 'axial' | 'coronal' | 'sagittal';
export type Convention = 'radiological' | 'neurological';

export const VIEWS: readonly ViewName[] = ['axial', 'coronal', 'sagittal'];

/**
 * Screen layout of a view: [horizontal world axis, vertical world axis, fixed world axis].
 * Vertical is always "+ up" (A on top in axial, S on top otherwise).
 */
const VIEW_AXES: Record<ViewName, [number, number, number]> = {
    axial: [0, 1, 2],
    coronal: [0, 2, 1],
    sagittal: [1, 2, 0],
};

export interface SliceGeometry {
    view: ViewName;
    width: number;
    height: number;
    /** Voxel axis along screen x / screen y / through the plane. */
    hAxis: number;
    vAxis: number;
    fixedAxis: number;
    /** Increasing the fixed voxel index moves towards −world (I / P / L). */
    fixedFlip: boolean;
    /** Screen column 0 is the LAST voxel along hAxis. */
    hReverse: boolean;
    /** Screen row 0 is the LAST voxel along vAxis. */
    vReverse: boolean;
    /** Side labels: [left, right, top, bottom]. */
    labels: [string, string, string, string];
    /** World spacing of one screen pixel column / row (for the aspect ratio). */
    pixelW: number;
    pixelH: number;
}

export function sliceGeometry(
    view: ViewName, dims: [number, number, number], o: Orientation, spacing: [number, number, number], convention: Convention,
): SliceGeometry {
    const [wh, wv, wf] = VIEW_AXES[view];
    // +1 when screen-right is +world. Only the R/L axis depends on the
    // convention; sagittal shows anterior on the left, as ITK-SNAP / FSLeyes do.
    const sh = wh === 0 ? (convention === 'neurological' ? 1 : -1) : -1;
    const hAxis = o.axisOf[wh], vAxis = o.axisOf[wv], fixedAxis = o.axisOf[wf];
    const hReverse = (sh < 0) !== o.flip[wh];
    const vReverse = !o.flip[wv];
    const rightLabel = sh > 0 ? POS[wh] : NEG[wh];
    const leftLabel = sh > 0 ? NEG[wh] : POS[wh];
    return {
        view,
        width: dims[hAxis], height: dims[vAxis],
        hAxis, vAxis, fixedAxis, fixedFlip: o.flip[wf], hReverse, vReverse,
        labels: [leftLabel, rightLabel, POS[wv], NEG[wv]],
        pixelW: spacing[hAxis], pixelH: spacing[vAxis],
    };
}

/** Voxel index along hAxis / vAxis for a screen column / row. */
export const colToVoxel = (g: SliceGeometry, col: number) => (g.hReverse ? g.width - 1 - col : col);
export const rowToVoxel = (g: SliceGeometry, row: number) => (g.vReverse ? g.height - 1 - row : row);
/** Both are involutions, so the inverse is the same function. */
export const voxelToCol = colToVoxel;
export const voxelToRow = rowToVoxel;

/**
 * Linear index (into a scalar volume) of screen pixel (0,0), and the step per
 * column and per row, for fixed voxel index `fixed` and volume `t`.
 */
export function sliceIndexing(vol: Pick<NiftiVolume, 'nx' | 'ny' | 'nz'>, g: SliceGeometry, fixed: number, t: number) {
    const strides = [1, vol.nx, vol.nx * vol.ny];
    const vs = vol.nx * vol.ny * vol.nz;
    const sh = strides[g.hAxis], sv = strides[g.vAxis], sf = strides[g.fixedAxis];
    const base = t * vs + fixed * sf
        + (g.hReverse ? (g.width - 1) * sh : 0)
        + (g.vReverse ? (g.height - 1) * sv : 0);
    return { base, colStep: g.hReverse ? -sh : sh, rowStep: g.vReverse ? -sv : sv };
}

/**
 * Pixels one slice is drawn with, at most. A volume only has to fit the byte
 * limit, so a single slice can be 16384 x 16384: buffers of that size (an
 * ImageData and a Float32Array, 8 bytes a pixel) and a loop over all of them
 * on every redraw were more than a tab holds (SD-38). A larger slice is drawn
 * from every `stride`-th column and row, like a large FITS image.
 */
export const MAX_SLICE_PIXELS = 4 * 1024 * 1024;

/** Columns / rows `g` is drawn with at `stride`. */
export const strideSize = (n: number, stride: number) => Math.ceil(n / stride);

/** The smallest step between sampled columns and rows that keeps a slice within `MAX_SLICE_PIXELS`. */
export function sliceStride(g: Pick<SliceGeometry, 'width' | 'height'>): number {
    let stride = Math.max(1, Math.ceil(Math.sqrt((g.width * g.height) / MAX_SLICE_PIXELS)));
    while (stride > 1 && strideSize(g.width, stride) * strideSize(g.height, stride) > MAX_SLICE_PIXELS) stride++;
    while (stride > 1 && strideSize(g.width, stride - 1) * strideSize(g.height, stride - 1) <= MAX_SLICE_PIXELS) stride--;
    return stride;
}

/**
 * Scaled values of a slice, row-major in screen order, into `out` (length ≥
 * the sampled width x height). With `stride` > 1 only every `stride`-th column
 * and row is taken: the output is `strideSize(width) x strideSize(height)`.
 */
export function extractSlice(vol: NiftiVolume, g: SliceGeometry, fixed: number, t: number, out: Float32Array, stride = 1): Float32Array {
    const { base, colStep, rowStep } = sliceIndexing(vol, g, fixed, t);
    const { data, slope, inter } = vol;
    const W = g.width, H = g.height;
    let p = 0;
    for (let r = 0; r < H; r += stride) {
        let idx = base + r * rowStep;
        for (let c = 0; c < W; c += stride, idx += colStep * stride) out[p++] = data[idx] * slope + inter;
    }
    return out;
}

/** Where a slice lands in a pane: offset and CSS px per slice column / row. */
export interface SliceFit { ox: number; oy: number; sx: number; sy: number }

export function fitSlice(paneW: number, paneH: number, g: SliceGeometry, margin: number, bottom = 0): SliceFit {
    const aw = Math.max(1, paneW - 2 * margin), ah = Math.max(1, paneH - 2 * margin - bottom);
    const k = Math.min(aw / (g.width * g.pixelW), ah / (g.height * g.pixelH));
    const sx = g.pixelW * k, sy = g.pixelH * k;
    return { ox: (paneW - g.width * sx) / 2, oy: (paneH - bottom - g.height * sy) / 2, sx, sy };
}
