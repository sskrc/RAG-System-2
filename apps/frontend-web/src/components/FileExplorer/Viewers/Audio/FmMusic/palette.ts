/* The colors the FM display is drawn in: the one place they are written (the colour check names this file as
   drawing data, `viewerColors.test.ts`).

   The display is a lit panel on the viewer's fixed stage ground (`STAGE.ground`, the same in every theme: what
   a canvas is judged against does not lighten because the room did). Its colours say what a channel is
   (FM, SSG, rhythm, ADPCM, PPZ), how loud it is, and whether it is silenced, as FMDSP's own palette does.
   They are chosen once for the dark ground; the chrome around the canvas (bar, buttons, the tone panel)
   follows the theme through the ordinary tokens and never uses these. */

import { STAGE } from '../../Common/viewerPalette';
import type { FmChannelGroup } from './fmView';

export interface GroupInk {
    /** A lit meter segment and key. */
    on: string;
    /** A dim one: the panel's unlit part. */
    off: string;
    /** The peak that is held and falls. */
    peak: string;
}

const GROUP_INK: Readonly<Record<FmChannelGroup, GroupInk>> = {
    fm: { on: '#4ade80', off: '#12301f', peak: '#bbf7d0' },
    ssg: { on: '#facc15', off: '#33290a', peak: '#fef08a' },
    rhythm: { on: '#fb923c', off: '#35200e', peak: '#fed7aa' },
    adpcm: { on: '#38bdf8', off: '#0c2a3a', peak: '#bae6fd' },
    ppz: { on: '#c084fc', off: '#2a1840', peak: '#e9d5ff' },
    scc: { on: '#f472b6', off: '#3a1428', peak: '#fbcfe8' },
    // the voices of the game consoles' and computers' sound chips (GME): no family of them is told apart
    wave: { on: '#2dd4bf', off: '#0d2f2b', peak: '#99f6e4' },
};

export const FM_PALETTE = {
    ground: STAGE.ground,
    /** Rows alternate, as FMDSP's panel does, so the eye follows a row across the canvas. */
    rowStripe: 'rgba(255, 255, 255, 0.025)',
    /** The row of the channel the tone panel is showing. */
    rowSelected: 'rgba(129, 140, 248, 0.16)',
    /** A line between the header and the rows, between columns. */
    rule: 'rgba(255, 255, 255, 0.10)',
    /** Column titles and labels. */
    textDim: '#8a8fa6',
    /** The numbers of a playing channel. */
    text: STAGE.ink,
    /** The numbers and meters of a channel that is silenced (muted, or not soloed). */
    silenced: '#5a5f72',
    silencedOff: '#1d2030',
    /** A channel that has nothing playing. */
    idle: '#3d4256',
    /** White keys and black keys of the unlit keyboard. */
    keyWhite: '#363b4d',
    keyBlack: '#0d0f16',
    keyEdge: '#05060a',
    /** The loud end of the meter, where it goes from the group's colour to a warning. */
    clip: '#f87171',
    /** The detune sign and the pan marks. */
    mark: '#a5b4fc',
    /** Spectrum bars. */
    spectrum: '#818cf8',
    spectrumPeak: '#c7d2fe',
} as const;

export function groupInk(group: FmChannelGroup): GroupInk {
    return GROUP_INK[group];
}

/** The groups the palette has an ink for (a group added to the view types without one fails the test, not the screen). */
export const PALETTE_GROUPS = Object.keys(GROUP_INK) as FmChannelGroup[];
