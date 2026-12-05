// A luminous-intensity distribution (what an IES or EULUMDAT file holds) and
// the lookups the viewer needs: the intensity in any direction, and the angles
// where it falls to half and a tenth of its peak.

/** How the stored C-planes stand for the full circle. */
export type Symmetry =
    | 'none'      // planes all the way round
    | 'axial'     // one plane stands for all
    | 'mirror0'   // symmetric about the C0-C180 plane (c -> -c)
    | 'mirror90'  // symmetric about the C90-C270 plane (c -> 180 - c)
    | 'quadrant'; // symmetric about both: planes C0 to C90 only

export interface Distribution {
    /** C-plane angles of the stored planes, ascending (degrees). */
    planes: number[];
    /** Vertical (gamma) angles, ascending (degrees; 0 is straight down for type C). */
    gammas: number[];
    /** intensity[plane][gamma] */
    intensity: number[][];
    symmetry: Symmetry;
}

const mod360 = (a: number): number => ((a % 360) + 360) % 360;

/** `a` brought into [lo, lo + 360). */
const unwrap = (a: number, lo: number): number => lo + mod360(a - lo);

function interpolate(values: number[], axis: number[], x: number): number {
    if (values.length === 0) return 0;
    if (x <= axis[0]) return values[0];
    const last = axis.length - 1;
    // past the last stored angle there is no data: the light does not go there
    if (x > axis[last]) return 0;
    if (x === axis[last]) return values[last];
    let hi = 1;
    while (hi < last && axis[hi] < x) hi++;
    const lo = hi - 1;
    const span = axis[hi] - axis[lo] || 1;
    const t = (x - axis[lo]) / span;
    return values[lo] * (1 - t) + values[hi] * t;
}

/** The intensity toward C-plane `c` at vertical angle `g` (degrees), interpolated. */
function intensityAt(d: Distribution, c: number, g: number): number {
    const { planes } = d;
    if (planes.length === 0) return 0;
    const lo = planes[0];
    const hi = planes[planes.length - 1];
    let plane = mod360(c);
    switch (d.symmetry) {
        case 'axial': plane = lo; break;
        case 'quadrant':
            if (plane > 180) plane = 360 - plane;
            if (plane > 90) plane = 180 - plane;
            break;
        case 'mirror0':
            plane = unwrap(plane, lo);
            if (plane > hi) plane = unwrap(-c, lo);
            break;
        case 'mirror90':
            plane = unwrap(plane, lo);
            if (plane > hi) plane = unwrap(180 - c, lo);
            break;
        default:
            plane = unwrap(plane, lo);
    }
    const column = (p: number) => interpolate(d.intensity[p], d.gammas, g);
    if (planes.length === 1) return column(0);
    // between two stored planes (wrapping from the last to the first for a full circle)
    if (d.symmetry === 'none' && plane > hi) {
        const t = (plane - hi) / (lo + 360 - hi || 1);
        return column(planes.length - 1) * (1 - t) + column(0) * t;
    }
    let j = 1;
    while (j < planes.length - 1 && planes[j] < plane) j++;
    const i = j - 1;
    const t = Math.min(1, Math.max(0, (plane - planes[i]) / (planes[j] - planes[i] || 1)));
    return column(i) * (1 - t) + column(j) * t;
}

export function peakIntensity(d: Distribution): number {
    let max = 0;
    for (const row of d.intensity) for (const v of row) if (v > max) max = v;
    return max;
}

/**
 * The curve of one section: the intensity at gamma = -180..180 (negative on the
 * far side of the axis, i.e. plane `c + 180`), every `step` degrees.
 */
export function sectionCurve(d: Distribution, c: number, step = 2): { angle: number; value: number }[] {
    const out: { angle: number; value: number }[] = [];
    for (let a = -180; a <= 180; a += step) {
        out.push({ angle: a, value: a >= 0 ? intensityAt(d, c, a) : intensityAt(d, c + 180, -a) });
    }
    return out;
}

/** The full angle where a section stays at or above `fraction` of the peak, around the peak direction. */
export function spreadAngle(curve: { angle: number; value: number }[], fraction: number): number | null {
    let peak = 0;
    let at = 0;
    curve.forEach((p, i) => { if (p.value > peak) { peak = p.value; at = i; } });
    if (peak <= 0) return null;
    const limit = peak * fraction;
    let a = at;
    while (a > 0 && curve[a - 1].value >= limit) a--;
    let b = at;
    while (b < curve.length - 1 && curve[b + 1].value >= limit) b++;
    return curve[b].angle - curve[a].angle;
}
