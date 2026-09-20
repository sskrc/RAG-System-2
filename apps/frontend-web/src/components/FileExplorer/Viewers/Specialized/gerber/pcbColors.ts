/**
 * The Gerber viewer's colours. All of them are CONTENT, not chrome.
 *
 * Two independent palettes live here, for the viewer's two modes:
 *
 * BOARD - what the fab would ship. A Gerber file carries no colour at all, so
 * the solder mask, the substrate and the surface finish are a choice the
 * ORDER makes, not the design: these are JLCPCB's mask colours and its two
 * finishes, which is what someone checking a board before uploading it wants
 * to see. They must not move with the app theme for the same reason a
 * photograph does not - this is the object, not the page around it.
 *
 * LAYERS - the false-colour overlay. Copper, mask, silk and drill get told
 * apart by hue, so the hue is the information.
 *
 * Board colours reach the SVG as custom properties (see `.pcb-board` in
 * viewers.css) rather than as inline fills: pcb-stackup tags its shapes with
 * classes and expects to colour them from a `<style>` element, which the SVG
 * sanitizer strips - correctly, since an inline `<style>` applies to the
 * whole document. Feeding the same classes from custom properties keeps the
 * colour switch to seven property writes, with no re-parse.
 */

import type { CSSProperties } from 'react';

/* ------------------------------------------------------------------ *
 * Board render
 * ------------------------------------------------------------------ */

export type PcbMaskColor = 'green' | 'red' | 'yellow' | 'blue' | 'white' | 'black' | 'purple';
export type PcbFinish = 'hasl' | 'enig';

export const PCB_MASK_COLORS: readonly PcbMaskColor[] =
    ['green', 'red', 'yellow', 'blue', 'white', 'black', 'purple'];
export const PCB_FINISHES: readonly PcbFinish[] = ['hasl', 'enig'];

interface MaskSkin {
    /** The mask itself, laid over copper and substrate at `opacity`. */
    sm: string;
    /**
     * Why the mask is not opaque: on a real board you can see the copper
     * through it, and that faint relief is most of what makes a render read
     * as a board rather than as a coloured rectangle.
     */
    opacity: number;
    /** Bare substrate, seen under the mask wherever there is no copper. */
    fr4: string;
    /** Copper under the mask - a touch lighter than the substrate. */
    cu: string;
    /** Silkscreen ink: white, except on the light masks where it is black. */
    ss: string;
    /** The chip of colour in the picker. What the finished board looks like. */
    swatch: string;
}

/**
 * Each entry is tuned so that `sm` composited over `fr4` at `opacity` lands
 * on `swatch` - the colour the board actually comes out. Change `sm` and
 * `swatch` together or the picker starts lying about the render.
 */
const MASK_SKINS: Record<PcbMaskColor, MaskSkin> = {
    green: { sm: '#04702f', opacity: 0.9, fr4: '#a89b63', cu: '#cfc9b0', ss: '#f4f5f2', swatch: '#177a3b' },
    red: { sm: '#8e161b', opacity: 0.9, fr4: '#a89b63', cu: '#cfc9b0', ss: '#f7f3f3', swatch: '#95292e' },
    yellow: { sm: '#c9a208', opacity: 0.9, fr4: '#a89b63', cu: '#cfc9b0', ss: '#1a1a1a', swatch: '#c6a219' },
    blue: { sm: '#0a2f7a', opacity: 0.92, fr4: '#a89b63', cu: '#cfc9b0', ss: '#f2f4f8', swatch: '#153a78' },
    white: { sm: '#eceae2', opacity: 0.94, fr4: '#a89b63', cu: '#cfc9b0', ss: '#1b1b1b', swatch: '#e8e6de' },
    black: { sm: '#111315', opacity: 0.94, fr4: '#a89b63', cu: '#cfc9b0', ss: '#ededee', swatch: '#1a1c1e' },
    purple: { sm: '#3d1f66', opacity: 0.92, fr4: '#a89b63', cu: '#cfc9b0', ss: '#f3f0f7', swatch: '#452a6b' },
};

/**
 * Surface finish: the colour of copper left bare in a mask opening, i.e.
 * every pad. HASL is solder, ENIG is gold over nickel - the one visible
 * difference between the two options on a fab's order page.
 */
const FINISH_COLORS: Record<PcbFinish, string> = {
    hasl: '#c3c7cc',
    enig: '#d9b757',
};

/** Solder paste, and the plotted board edge. Neither varies by order. */
const PASTE_COLOR = '#b7babe';
const OUTLINE_COLOR = '#0a0a0b';

export const maskSwatch = (mask: PcbMaskColor): string => MASK_SKINS[mask].swatch;
export const finishSwatch = (finish: PcbFinish): string => FINISH_COLORS[finish];

/**
 * The seven custom properties `.pcb-board` reads. Named for pcb-stackup's own
 * layer ids (fr4 / cu / cf / sm / ss / sp / out) so the two stay legible
 * against each other.
 */
export const boardColorVars = (mask: PcbMaskColor, finish: PcbFinish): CSSProperties => {
    const skin = MASK_SKINS[mask];
    return {
        '--pcb-fr4': skin.fr4,
        '--pcb-cu': skin.cu,
        '--pcb-cf': FINISH_COLORS[finish],
        '--pcb-sm': skin.sm,
        '--pcb-sm-opacity': String(skin.opacity),
        '--pcb-ss': skin.ss,
        '--pcb-sp': PASTE_COLOR,
        '--pcb-out': OUTLINE_COLOR,
    } as CSSProperties;
};

/* ------------------------------------------------------------------ *
 * Layer overlay
 * ------------------------------------------------------------------ */

/**
 * False colour per layer role, keyed by `layerRoleKey`.
 *
 * Front is warm and back is cool, so which side you are looking at is
 * readable without checking the list. These are composited with
 * `mix-blend-mode: screen` on a fixed dark stage, so they are chosen bright:
 * screen only ever adds light.
 */
const ROLE_COLORS: Record<string, string> = {
    'copper.top': '#e8544c',
    'copper.bottom': '#4f93e8',
    'copper.inner': '#b47ae6',
    'copper.all': '#e8544c',
    'soldermask.top': '#8a5ce0',
    'soldermask.bottom': '#3fb4a0',
    'silkscreen.top': '#eceef2',
    'silkscreen.bottom': '#98a0aa',
    'solderpaste.top': '#d2a750',
    'solderpaste.bottom': '#95803f',
    outline: '#f5d84a',
    drill: '#8b929c',
    drawing: '#6e757f',
    unknown: '#6e757f',
};

const ROLE_FALLBACK = '#8b929c';

export const roleColor = (roleKey: string): string =>
    ROLE_COLORS[roleKey] ?? ROLE_COLORS[roleKey.split('.')[0]] ?? ROLE_FALLBACK;
