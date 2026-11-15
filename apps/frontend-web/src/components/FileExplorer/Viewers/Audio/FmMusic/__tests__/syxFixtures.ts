/* Voices and files of our own for the tests of the SysEx voice viewer: the builders of scripts/fm-audio/syx-test/voice-builder.mjs (the same ones the engine's own tests
   use), loaded the way the KSS tests load their song builder. No voice of a manufacturer is in the repository. */

import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
export const SYX_TEST_DIR = here('../../../../../../../../../scripts/fm-audio/syx-test/');

export interface VoiceBuilder {
    dx7Voice(options?: Record<string, unknown>): Uint8Array;
    tx81zVoice(options?: Record<string, unknown>): Uint8Array;
    bulkDump(kind: 'dx7' | 'tx81z', voices: Uint8Array[], options?: { channel?: number; fill?: Uint8Array; countBytes?: number[] }): Uint8Array;
    singleDump(packed: Uint8Array, options?: { channel?: number }): Uint8Array;
    checksum(data: ArrayLike<number>): number;
}

let loaded: Promise<VoiceBuilder> | null = null;

export function voiceBuilder(): Promise<VoiceBuilder> {
    loaded ??= import(/* @vite-ignore */ pathToFileURL(path.join(SYX_TEST_DIR, 'voice-builder.mjs')).href) as Promise<VoiceBuilder>;
    return loaded;
}

/** A tiny xorshift: the same numbers every run. */
export function rng(seed: number): () => number {
    let s = (seed * 0x9e3779b1 + 0x1234567) >>> 0 || 1;
    return () => {
        s ^= s << 13;
        s >>>= 0;
        s ^= s >>> 17;
        s ^= s << 5;
        s >>>= 0;
        return s;
    };
}
