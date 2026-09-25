/**
 * Colours that ARE the drawing: element (CPK, as Jmol writes it), chain,
 * residue class and the B-factor / charge ramps, plus the scene's own
 * lighting. None of this follows the app's theme: an oxygen is red in every
 * theme because that is how a chemist reads it.
 */
import type { ResidueClass } from './elements';

/** Jmol's CPK variant, the de-facto standard molecular viewers share. */
const CPK: Record<string, string> = {
    H: '#ffffff', D: '#ffffc0', He: '#d9ffff', Li: '#cc80ff', Be: '#c2ff00', B: '#ffb5b5', C: '#909090',
    N: '#3050f8', O: '#ff0d0d', F: '#90e050', Ne: '#b3e3f5', Na: '#ab5cf2', Mg: '#8aff00', Al: '#bfa6a6',
    Si: '#f0c8a0', P: '#ff8000', S: '#ffff30', Cl: '#1ff01f', Ar: '#80d1e3', K: '#8f40d4', Ca: '#3dff00',
    Sc: '#e6e6e6', Ti: '#bfc2c7', V: '#a6a6ab', Cr: '#8a99c7', Mn: '#9c7ac7', Fe: '#e06633', Co: '#f090a0',
    Ni: '#50d050', Cu: '#c88033', Zn: '#7d80b0', Ga: '#c28f8f', Ge: '#668f8f', As: '#bd80e3', Se: '#ffa100',
    Br: '#a62929', Kr: '#5cb8d1', Rb: '#702eb0', Sr: '#00ff00', Y: '#94ffff', Zr: '#94e0e0', Nb: '#73c2c9',
    Mo: '#54b5b5', Tc: '#3b9e9e', Ru: '#248f8f', Rh: '#0a7d8c', Pd: '#006985', Ag: '#c0c0c0', Cd: '#ffd98f',
    In: '#a67573', Sn: '#668080', Sb: '#9e63b5', Te: '#d47a00', I: '#940094', Xe: '#429eb0', Cs: '#57178f',
    Ba: '#00c900', La: '#70d4ff', Ce: '#ffffc7', Pr: '#d9ffc7', Nd: '#c7ffc7', Pm: '#a3ffc7', Sm: '#8fffc7',
    Eu: '#61ffc7', Gd: '#45ffc7', Tb: '#30ffc7', Dy: '#1fffc7', Ho: '#00ff9c', Er: '#00e675', Tm: '#00d452',
    Yb: '#00bf38', Lu: '#00ab24', Hf: '#4dc2ff', Ta: '#4da6ff', W: '#2194d6', Re: '#267dab', Os: '#266696',
    Ir: '#175487', Pt: '#d0d0e0', Au: '#ffd123', Hg: '#b8b8d0', Tl: '#a6544d', Pb: '#575961', Bi: '#9e4fb5',
    Po: '#ab5c00', At: '#754f45', Rn: '#428296', Fr: '#420066', Ra: '#007d00', Ac: '#70abfa', Th: '#00baff',
    Pa: '#00a1ff', U: '#008fff', Np: '#0080ff', Pu: '#006bff', Am: '#545cf2', Cm: '#785ce3',
};
/** Jmol's "unknown element" pink. */
const UNKNOWN = '#ff1493';

export const elementColor = (el: string): string => CPK[el] ?? UNKNOWN;

/** Twenty distinguishable chain colours, cycled. */
const CHAINS = [
    '#4e9af1', '#f28e2b', '#59c263', '#e15759', '#b07aa1', '#edc948', '#76b7b2', '#ff9da7',
    '#9c755f', '#bab0ac', '#1f78b4', '#33a02c', '#fb9a99', '#fdbf6f', '#cab2d6', '#b15928',
    '#8dd3c7', '#bebada', '#80b1d3', '#fccde5',
];

export const chainColor = (index: number): string => CHAINS[((index % CHAINS.length) + CHAINS.length) % CHAINS.length];

export const RESIDUE_COLORS: Readonly<Record<ResidueClass, string>> = {
    hydrophobic: '#d8b24a',
    polar: '#5cc27a',
    acidic: '#e5484d',
    basic: '#4a7ff0',
    special: '#c8c8c8',
    nucleic: '#e8894a',
    water: '#9ed8f0',
    other: '#d25ad6',
};

/** The picked atom's halo. */
export const SELECTION = '#ffd400';

/** Unit-cell edges: a / b / c axes in the crystallographic red-green-blue, the rest neutral. */
export const CELL_AXES = { a: '#ff4040', b: '#40d040', c: '#4080ff', edge: '#a0a0b0' } as const;

/** Scene lighting (the model's look, not chrome): sky / ground bounce and a headlight. */
export const LIGHTS = { sky: 0xdfe8ff, ground: 0x30343c, key: 0xffffff } as const;

export type RGB = [number, number, number];

export function hexToRgb(hex: string): RGB {
    const v = Number.parseInt(hex.slice(1), 16);
    return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}

const lerp = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

const RAMP_LOW = hexToRgb('#2c5bd8');
const RAMP_MID = hexToRgb('#f2f2f2');
const RAMP_HIGH = hexToRgb('#d8322c');

/** Blue → white → red over t in [0, 1] (B-factor: low is ordered, high is mobile). */
export function ramp(t: number): RGB {
    const u = Math.max(0, Math.min(1, t));
    return u < 0.5 ? lerp(RAMP_LOW, RAMP_MID, u * 2) : lerp(RAMP_MID, RAMP_HIGH, (u - 0.5) * 2);
}

/** Charge: red negative → white → blue positive, symmetric around zero. */
export function chargeColor(q: number, maxAbs: number): RGB {
    const t = maxAbs > 0 ? Math.max(-1, Math.min(1, q / maxAbs)) : 0;
    return t < 0 ? lerp(RAMP_MID, RAMP_HIGH, -t) : lerp(RAMP_MID, RAMP_LOW, t);
}

/** The CSS gradient for a ramp legend, built from the same stops. */
export const RAMP_CSS = 'linear-gradient(90deg, #2c5bd8, #f2f2f2, #d8322c)';
export const CHARGE_CSS = 'linear-gradient(90deg, #d8322c, #f2f2f2, #2c5bd8)';

export const rgbCss = (c: RGB): string =>
    `rgb(${Math.round(c[0] * 255)}, ${Math.round(c[1] * 255)}, ${Math.round(c[2] * 255)})`;
