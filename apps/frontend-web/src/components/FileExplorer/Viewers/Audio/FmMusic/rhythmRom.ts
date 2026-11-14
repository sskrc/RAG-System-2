/* The rhythm's sound data: which image the engine is given, and that it is one the engine will take.

   The YM2608's rhythm part plays from an 8192-byte ROM image. The engine has none of its own: the page gives it the
   image the bundle ships (samples/ym2608-rhythm-cc0.bin, a substitute made for this player), or a ROM the person put next
   to the song. The engine refuses an image that is not exactly 8192 bytes or whose bytes are all one value, and a refusal
   in `load` would fail the whole song (pmdCore.ts). So the page judges the image first, with the same two rules, and an
   image it would refuse is not given: the substitute is, and the screen says why.

   What `load` is given is always one of: a good image, or `null` (no image at all: the rhythm is silent, and the screen
   says that). Never `undefined` (the engine would keep the last song's image) and never an empty array (that takes the image
   away). */

import { apiFetchOptional } from '../../../../../lib/api';
import { bundleList } from './bundleList';
import { readWithin } from './fetchWithin';
import { sha256Hex } from './sha256';

export const RHYTHM_ROM_SIZE = 8192;

/** How the rhythm part is made to sound: no image (silent), the substitute samples, or a ROM the person put next to the song. */
export type FmRhythmSource = 'none' | 'substitute' | 'user';

/** Why an image is not used: not 8192 bytes, or every byte the same value. */
export type RhythmRefusal = 'size' | 'uniform';

/** The engine's own rule (apps/fm-audio/pmd/wrapper.c `fm98_set_rhythm_rom`), as the page applies it before asking. */
export function refusalOf(rom: Uint8Array): RhythmRefusal | null {
    if (rom.length !== RHYTHM_ROM_SIZE) return 'size';
    for (let i = 1; i < rom.length; i++) if (rom[i] !== rom[0]) return null;
    return 'uniform';
}

export interface RhythmChoice {
    /** What `load` is given: a good image, or null for none. */
    rom: Uint8Array | null;
    source: FmRhythmSource;
    /** The person's image was not used, and why. */
    refused: RhythmRefusal | null;
}

/** The image to play the rhythm from: the person's if it is a ROM, else the shipped one if there is one, else none. */
export function chooseRhythm(personsRom: Uint8Array | null | undefined, shipped: Uint8Array | null): RhythmChoice {
    let refused: RhythmRefusal | null = null;
    if (personsRom) {
        refused = refusalOf(personsRom);
        if (!refused) return { rom: personsRom, source: 'user', refused: null };
    }
    const usable = shipped && !refusalOf(shipped) ? shipped : null;
    return usable ? { rom: usable, source: 'substitute', refused } : { rom: null, source: 'none', refused };
}

const SAMPLE_PATH = /^samples\/[\w.-]+\.bin$/;
const DIGEST = /^[0-9a-f]{64}$/;

/**
 * The image the bundle ships, if it is what the bundle's list says it is: 8192 bytes and the list's SHA-256. Null when the
 * list or the file cannot be had, or the file is not the one listed (a half-written bundle, a file swapped for another).
 */
export async function fetchShippedRhythmRom(origin: string, fetcher: typeof apiFetchOptional = apiFetchOptional): Promise<Uint8Array | null> {
    // each fetch has its time (fetchWithin.ts), and the list is asked for once for the page (bundleList.ts)
    const list = (await bundleList(origin, fetcher)) as { samples?: { id?: unknown; path?: unknown; sha256?: unknown; size?: unknown }[] } | null;
    const samples = list?.samples;
    const entry = Array.isArray(samples) ? samples.find((sample) => sample?.id === 'rhythm-rom') : undefined;
    if (!entry || typeof entry.path !== 'string' || !SAMPLE_PATH.test(entry.path) || typeof entry.sha256 !== 'string' || !DIGEST.test(entry.sha256) || entry.size !== RHYTHM_ROM_SIZE) return null;
    const url = new URL(`/libs/fm-audio/${entry.path}`, origin);
    url.searchParams.set('v', entry.sha256.slice(0, 16));
    const bytes = await readWithin(url.href, async (response) => new Uint8Array(await response.arrayBuffer()), fetcher);
    if (!bytes || bytes.length !== RHYTHM_ROM_SIZE || refusalOf(bytes) || sha256Hex(bytes) !== entry.sha256) return null;
    return bytes;
}

let shipped: Promise<Uint8Array | null> | null = null;

/** The shipped image, fetched once for the page; a failed one (a refusal, a timeout) is not kept, so the next ask tries again (a bundle that was being replaced). */
export function shippedRhythmRom(origin: string, fetcher: typeof apiFetchOptional = apiFetchOptional): Promise<Uint8Array | null> {
    if (!shipped) {
        const asking = fetchShippedRhythmRom(origin, fetcher);
        shipped = asking;
        void asking.then((rom) => {
            if (rom === null && shipped === asking) shipped = null;
        });
    }
    return shipped;
}

/** For a test: forget the kept answer. */
export function forgetShippedRhythmRom(): void {
    shipped = null;
}
