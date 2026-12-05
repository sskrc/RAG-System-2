/** What the audio decoders (research, game, container formats) hand to the viewer. */

import type { PcmClip } from './pcm';

/** A sound inside a container (.awb, .acb, .bnk): listed with its codec, decoded on request when this code can. */
export interface ContainerItem {
    id: string;
    name: string;
    codec: string;
    sampleRate: number;
    channels: number;
    seconds: number | null;
    /** Bytes of the stored sound. */
    size: number;
    /** Present when the codec is one this viewer can turn into PCM. */
    decode?: () => PcmClip;
}

/** A parameter file's frames (HTK features): `frames` rows of `dims` values. */
export interface FeatureMatrix {
    frames: number;
    dims: number;
    data: Float32Array;
    /** Seconds between frames. */
    period: number;
    kind: string;
}

export interface DecodedAudio {
    format: string;
    info: [string, string][];
    clip?: PcmClip;
    features?: FeatureMatrix;
    items?: ContainerItem[];
    /** Keys under `preview.audioExtra.note.*`. */
    notes: string[];
}

export interface RawOptions {
    rate?: number;
    channels?: number;
}

export const fmtSeconds = (s: number | null): string => (s === null || !Number.isFinite(s) ? '-' : s < 60 ? `${s.toFixed(2)} s` : `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`);
