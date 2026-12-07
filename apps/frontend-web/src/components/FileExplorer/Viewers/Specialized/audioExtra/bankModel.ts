/** What every sound-bank reader hands the viewer: a tree to browse and samples to play. */

import type { PcmClip } from './pcm';

export interface BankSample {
    id: number;
    name: string;
    sampleRate: number;
    /** Length in frames; 0 when unknown. */
    frames: number;
    /** Short description of the encoding (`16-bit`, `Ogg Vorbis`, ...). */
    codec: string;
    loop?: [number, number];
    rootKey?: number;
    /** Decodes the sample; absent when it cannot be played. */
    load?: () => Promise<PcmClip>;
}

export interface BankNode {
    label: string;
    /** Dim text after the label (key range, bank/preset number, ...). */
    meta?: string;
    /** Selecting this node shows the sample with this id. */
    sampleId?: number;
    children?: BankNode[];
}

/** One key and velocity range a keyboard can answer with a sample. */
export interface BankZone {
    lo: number;
    hi: number;
    vlo: number;
    vhi: number;
    sampleId: number;
    /** Unity note of this zone when it differs from the sample's. */
    rootKey?: number;
}

export interface Bank {
    /** `sf2`, `sfz`, `dls`, `gig`, `sampler`. */
    family: string;
    info: [string, string][];
    tree: BankNode[];
    /** Heading of the tree tab (`presets`, `regions`, `instruments`, `strings`). */
    treeKind: 'presets' | 'regions' | 'instruments' | 'strings';
    samples: BankSample[];
    /** Key/velocity ranges for the keyboard; absent when the reader has none. */
    zones?: BankZone[];
    /** What was left out or guessed. */
    notes: string[];
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function noteName(n: number): string {
    if (!Number.isFinite(n) || n < 0 || n > 127) return String(n);
    return `${NOTE_NAMES[n % 12]}${Math.floor(n / 12) - 1}`;
}

export const keyRangeText = (lo: number, hi: number) => (lo === hi ? noteName(lo) : `${noteName(lo)}-${noteName(hi)}`);
