/* What the tests of the MUCOM88 MML engine share: the songs (scripts/fm-audio/muc-test/songs, written for these tests, CC0), the real WASM
   (apps/fm-audio/muc's build, under public/libs/fm-audio: not committed, so the tests that need it are skipped where it is not built), and a few
   measurements of PCM. */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { MucCore, type MucModule } from '../mucCore';

const here = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
export const ENGINE_DIR = here('../../../../../../../public/libs/fm-audio/engines/muc/');
export const TEST_DIR = here('../../../../../../../../../scripts/fm-audio/muc-test/');
export const SONG_DIR = path.join(TEST_DIR, 'songs/');
export const ROM_PATH = here('../../../../../../../../../apps/fm-audio/rhythm/ym2608-rhythm-cc0.bin');
export const BUILT = fs.existsSync(path.join(ENGINE_DIR, 'muc.wasm'));
export const RATE = 55467;

export const songBytes = (name: string): Uint8Array => new Uint8Array(fs.readFileSync(path.join(SONG_DIR, name)));
export const songNames = (): string[] => fs.readdirSync(SONG_DIR).filter((name) => name.endsWith('.muc')).sort();
export const textBytes = (text: string): Uint8Array => new TextEncoder().encode(text);
export const rhythmRom = (): Uint8Array => new Uint8Array(fs.readFileSync(ROM_PATH));

/** A tone of four sine operators, all carriers: the part makes one pure tone. */
export const SINE_TONE = `@1:{
  0, 7
  31, 0, 0, 7, 0, 0, 0, 1, 0
  31, 0, 0, 7, 0, 127, 0, 1, 0
  31, 0, 0, 7, 0, 127, 0, 1, 0
  31, 0, 0, 7, 0, 127, 0, 1, 0
}
`;

export async function newModule(): Promise<MucModule> {
    const g = globalThis as Record<string, unknown>;
    g.WorkerGlobalScope ??= class {};
    g.self ??= globalThis;
    g.location ??= { href: pathToFileURL(ENGINE_DIR).href };
    const glue = (await import(/* @vite-ignore */ pathToFileURL(path.join(ENGINE_DIR, 'muc.mjs')).href)) as { default: (o: object) => Promise<MucModule> };
    return glue.default({ wasmBinary: fs.readFileSync(path.join(ENGINE_DIR, 'muc.wasm')) });
}

export async function newCore(options: ConstructorParameters<typeof MucCore>[1] = {}): Promise<MucCore> {
    return new MucCore(await newModule(), options);
}

/** `frames` frames of stereo from the core, in blocks of `block`. */
export function renderAll(core: MucCore, frames: number, block = 4096): Int16Array {
    const out = new Int16Array(frames * 2);
    let done = 0;
    while (done < frames) {
        const n = Math.min(block, frames - done);
        out.set(core.render(n), done * 2);
        done += n;
    }
    return out;
}

export const sha = (samples: Int16Array): string => crypto.createHash('sha256').update(Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength)).digest('hex');

export const peak = (pcm: Int16Array, from = 0, to = pcm.length / 2): number => {
    let top = 0;
    for (let i = from * 2; i < to * 2; i++) top = Math.max(top, Math.abs(pcm[i]));
    return top;
};

/** The frequency of the left channel from `from` on, by the distance of its rising crossings of its own mean (an SSG's square wave is above zero all the time). 0 when there are too few. */
export function frequency(pcm: Int16Array, from = 0, to = pcm.length / 2): number {
    let sum = 0;
    for (let i = from; i < to; i++) sum += pcm[i * 2];
    const mean = sum / Math.max(1, to - from);
    let crossings = 0;
    let first = -1;
    let last = -1;
    for (let i = from + 1; i < to; i++) {
        if (pcm[(i - 1) * 2] < mean && pcm[i * 2] >= mean) {
            crossings++;
            if (first < 0) first = i;
            last = i;
        }
    }
    return crossings > 2 ? ((crossings - 1) * RATE) / (last - first) : 0;
}

/** The notes' frequencies in Hz: A4 is 440, `semitone` from C0 (C4 is 48). */
export const hz = (semitone: number): number => 440 * 2 ** ((semitone - 57) / 12);
