// The waveform's own colours, GTKWave-style: they say what a signal IS
// (driven data, unknown, high impedance) and must not follow the app theme.
// Everything else on the canvas (ground, ruler ink, grid) comes from STAGE.

export const WAVE = {
    /** A driven 0/1 level or a valid bus value. */
    data: '#4ade80',
    /** Faint fill inside a bus hexagon. */
    busFill: 'rgba(74, 222, 128, 0.10)',
    /** Unknown (x, u, w, -). */
    unknown: '#f87171',
    unknownFill: 'rgba(248, 113, 113, 0.22)',
    /** High impedance (z). */
    highZ: '#fbbf24',
    /** Many transitions inside one pixel column. */
    dense: 'rgba(74, 222, 128, 0.55)',
    /** Real-valued traces. */
    real: '#60a5fa',
    realFill: 'rgba(96, 165, 250, 0.10)',
    /** The time cursor and its label on the ruler. */
    cursor: '#facc15',
    cursorText: '#0b0b10',
    /** The selected row's band. */
    selected: 'rgba(250, 204, 21, 0.08)',
} as const;
