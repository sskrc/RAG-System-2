/* The PMD engine's core: the Emscripten module of apps/fm-audio/pmd (98fmplayer's driver and
   chip behind the `fm98_*` API of wrapper.c) in the shape the Worker's session uses.

   The contract of every call, and what the engine refuses, is
   fm-music-viewer-f2a-2026-11-14.md and docs/fm-audio.md. The rules this file keeps:
   every pointer given to the module is one `fm98_alloc` gave out; a buffer is freed on
   every path; no call is bigger than the sizes the module states (`fm98_layout`). */

import { FmEngineError, type FmEngineCore } from './engineCore';
import type { FmCompanion, FmCore, FmCoreChoice, FmCoreInfo, FmErrorCode, FmFile, FmMask, FmMeasure, FmSongInfo } from './engine-protocol';
import { PMD_HEADER, PMD_LAYOUT_KEYS, type PmdLayout } from './pmdState';

/** The module as Emscripten makes it (`-sMODULARIZE -sEXPORT_ES6`); only what is used here. */
export interface PmdModule {
    HEAPU8: Uint8Array;
    HEAP16: Int16Array;
    HEAPU32: Uint32Array;
    _fm98_sample_rate(): number;
    _fm98_layout(index: number): number;
    _fm98_alloc(length: number): number;
    _fm98_free(pointer: number): number;
    _fm98_pmd_load(pointer: number, length: number): number;
    _fm98_pmd_unload(): number;
    _fm98_pmd_set_core(chip: number, ssg: number): number;
    _fm98_pmd_core(which: number): number;
    _fm98_pmd_pcm_name(slot: number, out: number, cap: number): number;
    _fm98_pmd_pcm_status(slot: number): number;
    _fm98_pmd_load_pcm(slot: number, pointer: number, length: number): number;
    _fm98_pmd_render(out: number, frames: number): number;
    _fm98_pmd_skip(frames: number): number;
    _fm98_pmd_measure(loops: number, maxTicks: number, out4: number): number;
    _fm98_pmd_text(line: number, out: number, cap: number): number;
    _fm98_pmd_tone_count(): number;
    _fm98_pmd_tone(index: number, out44: number): number;
    _fm98_pmd_set_mask(opna: number, ppz8: number): void;
    _fm98_pmd_state(out: number, capWords: number): number;
    _fm98_set_rhythm_rom(pointer: number, length: number): number;
}

/** Return codes of wrapper.c. */
const CODE_OF: Record<number, FmErrorCode> = {
    [-1]: 'state', [-2]: 'size', [-3]: 'format', [-4]: 'nomem', [-5]: 'arg', [-6]: 'unsupported', [-7]: 'stalled',
};

function fail(call: string, result: number): never {
    throw new FmEngineError(CODE_OF[result] ?? 'internal', `${call} gave ${result}`);
}

/** The slots a song's files go in (wrapper.c: 0 PPC, 1 PPZ1, 2 PPZ2, 3 PPS). */
const FILE_SLOTS = [0, 1, 2, 3];
/** The cores, in the numbers of fm98_pmd_set_core. */
const CORES: FmCore[] = ['libopna', 'ymfm'];
const NAME_BYTES_MAX = 16;
const TEXT_BYTES_MAX = 1024;
const TEXT_LINES_MAX = 256;
const STATUS: FmCompanion['status'][] = ['needed', 'needed', 'loaded', 'broken', 'unsupported'];

function readPmdLayout(module: PmdModule): PmdLayout {
    const layout: Record<string, number> = {};
    PMD_LAYOUT_KEYS.forEach((key, i) => {
        layout[key] = module._fm98_layout(i);
    });
    return layout as PmdLayout;
}

export class PmdCore implements FmEngineCore {
    readonly sampleRate: number;
    readonly renderMaxFrames: number;
    readonly skipMaxFrames: number;
    readonly layout: PmdLayout;
    readonly #m: PmdModule;
    readonly #statePtr: number;
    readonly #textPtr: number;
    readonly #pcmPtr: number;
    readonly #tonePtr: number;
    readonly #scratchPtr: number;

    constructor(module: PmdModule) {
        this.#m = module;
        this.sampleRate = module._fm98_sample_rate();
        this.layout = readPmdLayout(module);
        this.renderMaxFrames = this.layout.renderMax;
        this.skipMaxFrames = this.layout.skipMax;
        const alloc = (bytes: number): number => {
            const pointer = module._fm98_alloc(bytes);
            if (!pointer) throw new FmEngineError('nomem', `fm98_alloc refused ${bytes} bytes`);
            return pointer;
        };
        this.#statePtr = alloc(this.layout.stateWords * 4);
        this.#textPtr = alloc(TEXT_BYTES_MAX);
        this.#pcmPtr = alloc(this.layout.renderMax * 4);
        this.#tonePtr = alloc(this.layout.toneWords * 4);
        this.#scratchPtr = alloc(512);
    }

    /** Runs `call` with a copy of `bytes` in a buffer the module gave out, and frees it. */
    #withBytes<T>(bytes: Uint8Array, call: (pointer: number) => T): T {
        // an empty file still has a buffer to point at
        const pointer = this.#m._fm98_alloc(Math.max(1, bytes.length));
        if (!pointer) throw new FmEngineError('nomem', `fm98_alloc refused ${bytes.length} bytes`);
        try {
            this.#m.HEAPU8.set(bytes, pointer);
            return call(pointer);
        } finally {
            this.#m._fm98_free(pointer);
        }
    }

    load(song: Uint8Array, files: FmFile[], rhythmRom: Uint8Array | null | undefined, core?: FmCoreChoice): FmSongInfo {
        const m = this.#m;
        if (rhythmRom !== undefined) this.#setRhythmRom(rhythmRom);
        if (core) this.#setCore(core);
        const loaded = this.#withBytes(song, (p) => m._fm98_pmd_load(p, song.length));
        if (loaded < 0) fail('fm98_pmd_load', loaded);
        for (const file of files) {
            // a broken file is not a failure of the song: its status says so, and the song plays without it
            this.#withBytes(file.bytes, (p) => m._fm98_pmd_load_pcm(file.slot, p, file.bytes.length));
        }
        return { text: this.#textLines(), tones: this.#tones(), companions: this.#companions(), core: this.#core() };
    }

    /** The cores the engine has set: the ones the song that is loaded now plays on (a core is not changed while a song is loaded). */
    #core(): FmCoreInfo {
        return { chip: CORES[this.#m._fm98_pmd_core(0)] ?? 'ymfm', ssg: CORES[this.#m._fm98_pmd_core(1)] ?? 'libopna' };
    }

    /** The engine takes a core only when no song is loaded: the song that is loaded is dropped first (a load follows at once). */
    #setCore(choice: FmCoreChoice): void {
        const m = this.#m;
        const current = this.#core();
        const chip = choice.chip ?? current.chip;
        const ssg = choice.ssg ?? (chip === 'libopna' ? 'libopna' : current.ssg);
        m._fm98_pmd_unload();
        const result = m._fm98_pmd_set_core(CORES.indexOf(chip), CORES.indexOf(ssg));
        if (result < 0) fail('fm98_pmd_set_core', result);
    }

    #setRhythmRom(rom: Uint8Array | null): void {
        const m = this.#m;
        const result = rom === null ? m._fm98_set_rhythm_rom(0, 0) : this.#withBytes(rom, (p) => m._fm98_set_rhythm_rom(p, rom.length));
        if (result < 0) fail('fm98_set_rhythm_rom', result);
    }

    #textLines(): (Uint8Array | null)[] {
        const lines: (Uint8Array | null)[] = [];
        for (let line = 0; line < TEXT_LINES_MAX; line++) {
            const n = this.#m._fm98_pmd_text(line, this.#textPtr, TEXT_BYTES_MAX);
            lines.push(n < 0 ? null : this.#m.HEAPU8.slice(this.#textPtr, this.#textPtr + Math.min(n, TEXT_BYTES_MAX)));
        }
        while (lines.length > 0 && lines[lines.length - 1] === null) lines.pop();
        return lines;
    }

    #tones(): Uint32Array[] {
        const m = this.#m;
        const count = m._fm98_pmd_tone_count();
        const tones: Uint32Array[] = [];
        for (let i = 0; i < count; i++) {
            if (m._fm98_pmd_tone(i, this.#tonePtr) < 0) break;
            tones.push(m.HEAPU32.slice(this.#tonePtr >> 2, (this.#tonePtr >> 2) + this.layout.toneWords));
        }
        return tones;
    }

    #companions(): FmCompanion[] {
        const m = this.#m;
        const found: FmCompanion[] = [];
        for (const slot of FILE_SLOTS) {
            const status = m._fm98_pmd_pcm_status(slot);
            if (status <= 0) continue;
            const n = m._fm98_pmd_pcm_name(slot, this.#scratchPtr, NAME_BYTES_MAX);
            if (n < 0) continue;
            found.push({ slot, nameBytes: m.HEAPU8.slice(this.#scratchPtr, this.#scratchPtr + Math.min(n, NAME_BYTES_MAX)), status: STATUS[status] ?? 'needed' });
        }
        return found;
    }

    render(frames: number): Int16Array {
        if (!Number.isInteger(frames) || frames <= 0 || frames > this.renderMaxFrames) throw new FmEngineError('arg', `render of ${frames} frames`);
        const result = this.#m._fm98_pmd_render(this.#pcmPtr, frames);
        if (result < 0) fail('fm98_pmd_render', result);
        const start = this.#pcmPtr >> 1;
        return this.#m.HEAP16.subarray(start, start + frames * 2);
    }

    skip(frames: number): void {
        if (!Number.isInteger(frames) || frames <= 0 || frames > this.skipMaxFrames) throw new FmEngineError('arg', `skip of ${frames} frames`);
        const result = this.#m._fm98_pmd_skip(frames);
        if (result < 0) fail('fm98_pmd_skip', result);
    }

    state(): Uint32Array {
        const result = this.#m._fm98_pmd_state(this.#statePtr, this.layout.stateWords);
        if (result < 0) fail('fm98_pmd_state', result);
        return this.#m.HEAPU32.slice(this.#statePtr >> 2, (this.#statePtr >> 2) + this.layout.stateWords);
    }

    loopCount(state: Uint32Array): number {
        return state[PMD_HEADER.loopCount];
    }

    measure(loops: number, maxTicks: number): FmMeasure {
        const m = this.#m;
        const out = m._fm98_alloc(16);
        if (!out) throw new FmEngineError('nomem', 'fm98_alloc refused 16 bytes');
        try {
            const result = m._fm98_pmd_measure(loops, maxTicks, out);
            if (result < 0) fail('fm98_pmd_measure', result);
            const words = m.HEAPU32.subarray(out >> 2, (out >> 2) + 4);
            return {
                result: words[0] === 0 ? 'loops' : words[0] === 1 ? 'ended' : 'budget',
                frames: words[2],
                loopFrame: words[3] === 0xffffffff ? null : words[3],
            };
        } finally {
            m._fm98_free(out);
        }
    }

    setMask(mask: FmMask): void {
        this.#m._fm98_pmd_set_mask(mask.opna >>> 0, mask.ppz8 >>> 0);
    }

    unload(): void {
        this.#m._fm98_pmd_unload();
    }
}
