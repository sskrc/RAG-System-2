/**
 * The colors a viewer cannot get from CSS.
 *
 * Three places in a viewer are out of the cascade's reach, and each of them had
 * accumulated its own hand-picked near-blacks:
 *
 *   - **three.js and canvas.** `scene.background = new THREE.Color(0x…)` and
 *     `ctx.fillStyle = '…'` take a parsed color, not a custom property. Nine
 *     call sites each paired a JS literal with a CSS `background` on the
 *     wrapper and kept the two in step by hand.
 *   - **sandboxed iframes.** A `srcDoc` document written with
 *     `sandbox="allow-scripts"` and no `allow-same-origin` has an opaque
 *     origin: `var(--text-primary)` inside it resolves to nothing. EpubPreview
 *     had a dead one for exactly this reason.
 *   - **SVG and image encoders** that need a concrete value to write into a
 *     file the user may save.
 *
 * Both groups below are deliberately fixed across themes, for the two reasons
 * the token layer already gives:
 *
 *   STAGE  is the neutral ground pixels are judged against - a light box. It
 *          does not change color because the room did, which is also why the
 *          controls that float on it stay light-on-dark in every theme.
 *   PAPER  is a document's own page. The app does not repaint someone else's
 *          document. Its values are the LIGHT theme's, so a page laid out by
 *          us (which carries `data-theme="light"`, letting the ordinary tokens
 *          resolve light) and a page rendered inside a sandboxed frame agree;
 *          `viewerPalette.test.ts` reads index.css and fails if they drift.
 */

/** The ground a canvas, 3D viewport or image sits on. Mirrors `--media-ground`. */
export const STAGE = {
    ground: '#0b0b10',
    /** Alpha checkerboard, mirroring `--checker-a` / `--checker-b`. */
    checkerA: '#222222',
    checkerB: '#1a1a1a',
    /**
     * Furniture drawn into the scene itself: a floor grid, a build plate, an
     * axis cross. Five viewers built `THREE.GridHelper` with five different
     * pairs; these are the most legible of them. Opaque because a
     * `THREE.Color` cannot parse `rgba()`, which is why none of the app's
     * line tokens could be used even if the cascade reached here.
     */
    gridMajor: '#334155',
    gridMinor: '#1e293b',
    /**
     * Ink that has to contrast with `ground`, for a canvas or SVG stroke that
     * a `var()` cannot reach. Mirrors `--on-media-text` in intent; it is a
     * plain hex because `ctx.strokeStyle` and `THREE.Color` want one, and
     * because a DXF entity carrying neither its own colour number nor a layer
     * colour means ACI 0/7 - "contrast with the paper" - which is the one
     * drawing colour that legitimately follows the ground.
     */
    ink: '#d0d0e0',
} as const;

/**
 * A document's page, as plain strings for the contexts that cannot read a
 * custom property. Every value is the light theme's, token by token.
 */
export const PAPER = {
    /** `--bg-elevated` */
    bg: '#ffffff',
    /** `--text-primary` */
    ink: '#0f172a',
    /** `--text-secondary` */
    inkSoft: '#475569',
    /** `--text-muted` */
    inkMuted: '#5b6473',
    /** `--border-color` */
    rule: 'rgba(15, 23, 42, 0.12)',
    /** `--bg-color`: the mat a page sits on when it does not fill the frame. */
    mat: '#eef1f7',
    /** `--bg-inset`: a tinted block inside the page (a code cell, a table head). */
    inset: '#e4e8f2',
    /** `--accent-primary` */
    link: '#4f46e5',
} as const;

/**
 * The token each PAPER entry copies, so the test can check them without
 * repeating the mapping a third time.
 */
export const PAPER_TOKENS: Readonly<Record<keyof typeof PAPER, string>> = {
    bg: '--bg-elevated',
    ink: '--text-primary',
    inkSoft: '--text-secondary',
    inkMuted: '--text-muted',
    rule: '--border-color',
    mat: '--bg-color',
    inset: '--bg-inset',
    link: '--accent-primary',
};

/** Likewise for STAGE, for the two entries that mirror a token. */
export const STAGE_TOKENS: Readonly<Partial<Record<keyof typeof STAGE, string>>> = {
    ground: '--media-ground',
    checkerA: '--checker-a',
    checkerB: '--checker-b',
};

/**
 * Monaco's built-in theme, by color scheme.
 *
 * The editor ships its own token colors and cannot read ours, so this is the
 * one place the code surface is chosen rather than resolved. Keyed by scheme
 * for the reason the rest of this file is: a theme added later says which side
 * it is on and gets the matching editor without a code change. 'vs' is
 * Monaco's light theme; the name is historical.
 */
export const MONACO_THEME = { dark: 'vs-dark', light: 'vs' } as const;

/** `0x…` form, for the three.js constructors that want a number. */
export const hexToInt = (hex: string): number => Number.parseInt(hex.replace('#', ''), 16);
