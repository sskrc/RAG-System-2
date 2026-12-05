/**
 * Atom label colours in a structure diagram. Chemists colour heteroatom
 * labels (N blue, O red, S yellow...) and leave carbon and hydrogen in the
 * ink; the shades are CPK pulled to mid-tones so they read on both the light
 * and the dark page (Jmol's pure yellow sulphur vanishes on white).
 */
const INK: Record<string, string> = Object.assign(Object.create(null) as Record<string, string>, {
    N: '#3b5bdb', O: '#e03131', S: '#c99a00', P: '#e8590c', F: '#2f9e44', Cl: '#2b9e3a', Br: '#a8442b', I: '#9c36b5',
    B: '#d6336c', Si: '#b08968', Se: '#d9822b',
});

/** The label's colour, or undefined to use the theme's ink. */
export const labelInk = (el: string): string | undefined => INK[el];
