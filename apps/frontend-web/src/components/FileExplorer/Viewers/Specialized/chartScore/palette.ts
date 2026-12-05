/**
 * The colours the rhythm-game charts and the piano rolls paint with.
 *
 * These are drawing data, not chrome: a lane's hue is the game's own (the
 * white and blue keys of a BMS keyboard, the red scratch, the don and ka of
 * Taiko, the five frets of a guitar chart). They sit on the fixed
 * `STAGE.ground`, so they are chosen once for that dark ground and do not
 * follow the theme. Grid lines and text come from `STAGE`.
 */

import type { NoteType } from './rhythm';

export const LANE_SCRATCH = '#ff5a5a';
export const LANE_KEY_A = '#e8ecf4';
export const LANE_KEY_B = '#5aa9ff';
export const LANE_POP = ['#f4f4f4', '#ffe14d', '#5cd65c', '#4d9bff', '#ff5a5a'] as const;
export const LANE_FRETS = ['#3ddc5a', '#ff4d4d', '#ffe14d', '#4d9bff', '#ff9a3d'] as const;
export const LANE_ARROWS = ['#ff6bd6', '#4dc3ff', '#5cff7a', '#ffd84d'] as const;
export const LANE_SEKAI = '#7fe7ff';

/** Per-type paint for notes whose colour does not come from their lane. */
export const NOTE_COLORS: Readonly<Record<NoteType, string>> = {
    tap: '#e8ecf4',
    hold: '#8fd0ff',
    mine: '#9b9b9b',
    roll: '#ffd84d',
    flick: '#ff6b9a',
    critical: '#ffe14d',
    guide: '#7fe7a8',
    don: '#ff5a3d',
    ka: '#4dc3ff',
    bigDon: '#ff5a3d',
    bigKa: '#4dc3ff',
    drumroll: '#ffd84d',
    bigDrumroll: '#ffd84d',
    balloon: '#ff9a3d',
};

export const NOTE_OUTLINE = 'rgba(0, 0, 0, 0.55)';
export const HOLD_BODY_ALPHA = 0.45;
export const GOGO_BAND = 'rgba(255, 140, 60, 0.16)';
export const MEASURE_LINE = 'rgba(255, 255, 255, 0.42)';
export const BEAT_LINE = 'rgba(255, 255, 255, 0.12)';
export const MARKER_TEXT = '#ffd166';
export const LANE_DIVIDER = 'rgba(255, 255, 255, 0.08)';

/** One hue per voice of a piano roll (a kern spine, an MML channel). */
export const VOICE_COLORS = ['#7fd4ff', '#ffb347', '#b9f18c', '#f4a3ff', '#ff7b7b', '#ffd166', '#9fe0cf', '#d6deeb'] as const;
export const ROLL_KEY_BLACK = 'rgba(255, 255, 255, 0.05)';
