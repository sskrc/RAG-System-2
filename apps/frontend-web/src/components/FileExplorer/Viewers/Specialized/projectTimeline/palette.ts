/**
 * The colours the project timeline paints clips with.
 *
 * Drawing data, not chrome: a clip's hue says what kind of thing it is (picture,
 * sound, MIDI, caption), as in the NLE and DAW timelines these files come from.
 * They are mid-tone fills with one dark ink, so they read on both themes.
 */
import type { ClipKind } from './model';

const CLIP_FILL: Readonly<Record<ClipKind, string>> = {
    video: '#6aa8e8',
    audio: '#5cc9a7',
    midi: '#e6a34f',
    text: '#c792ea',
    image: '#e88ab0',
    transition: '#d6d16a',
    gap: '#9aa3b2',
    other: '#a9b4c6',
};

/** Ink on a clip fill. */
export const CLIP_INK = '#14181f';

export const clipFill = (kind: ClipKind): string => CLIP_FILL[kind];
