/* The core of the PMD engine and of the FMP engine: the Emscripten module of apps/fm-audio/pmd or apps/fm-audio/fmp (98fmplayer's
   driver and chip behind the `fm98_*` API of wrapper.c) in the shape the Worker's session uses. The two modules have the same API
   with `fm98_pmd_*` or `fm98_fmp_*` for the driver's calls, and the same layout of the state, so one class speaks to both: the
   driver is told when the core is made (fm-music-viewer-f3-2026-11-15.md).

   The contract of every call, and what the engine refuses, is
   fm-music-viewer-f2a-2026-11-14.md and docs/fm-audio.md. The rules this file keeps:
   every pointer given to the module is one `fm98_alloc` gave out; a buffer is freed on
   every path; no call is bigger than the sizes the module states (`fm98_layout`). */

import { FmEngineError, type FmEngineCore } from './engineCore';
import type { FmCompanion, FmCore, FmCoreChoice, FmCoreInfo, FmErrorCode, FmFile, FmMask, FmMeasure, FmSongInfo } from './engine-protocol';
import { PMD_HEADER, PMD_LAYOUT_KEYS, type PmdLayout } from './pmdState';

/** The calls of one driver, as the C API names them with the driver's name left out (`_fm98_pmd_load` is `load`). */
interface DriverCalls {
    load(pointer: number, length: number): number;
    unload(): number;
    set_core(chip: number, ssg: number): number;
    core(which: number): number;
    pcm_name(slot: number, out: number, cap: number): number;
    pcm_status(slot: number): number;
    load_pcm(slot: number, pointer: number, length: number): number;
    render(out: number, frames: number): number;
    skip(frames: number): number;
    measure(loops: number, maxTicks: number, out4: number): number;
    text(line: number, out: number, cap: number): number;
    tone_count(): number;
    tone(index: number, out44: number): number;
    set_mask(opna: number, ppz8: number): void;
    state(out: number, capWords: number): number;
}

/** What both modules have as Emscripten makes them (`-sMODULARIZE -sEXPORT_ES6`); only what is used here. */
interface Fm98Module {
    HEAPU8: Uint8Array;
    HEAP16: Int16Array;
    HEAPU32: Uint32Array;
    _fm98_sample_rate(): number;
    _fm98_layout(index: number): number;
    _fm98_alloc(length: number): number;
    _fm98_free(pointer: number): number;
    _fm98_set_rhythm_rom(pointer: number, length: number): number;
}

/** The PMD module: the driver's calls are `fm98_pmd_*`. */
export interface PmdModule extends Fm98Module {
    _fm98_pmd_load: DriverCalls['load'];
    _fm98_pmd_unload: DriverCalls['unload'];
    _fm98_pmd_set_core: DriverCalls['set_core'];
    _fm98_pmd_core: DriverCalls['core'];
    _fm98_pmd_pcm_name: DriverCalls['pcm_name'];
    _fm98_pmd_pcm_status: DriverCalls['pcm_status'];
    _fm98_pmd_load_pcm: DriverCalls['load_pcm'];
    _fm98_pmd_render: DriverCalls['render'];
    _fm98_pmd_skip: DriverCalls['skip'];
    _fm98_pmd_measure: DriverCalls['measure'];
    _fm98_pmd_text: DriverCalls['text'];
    _fm98_pmd_tone_count: DriverCalls['tone_count'];
    _fm98_pmd_tone: DriverCalls['tone'];
    _fm98_pmd_set_mask: DriverCalls['set_mask'];
    _fm98_pmd_state: DriverCalls['state'];
}

/** The FMP module: the same calls as `fm98_fmp_*`. */
export interface FmpModule extends Fm98Module {
    _fm98_fmp_load: DriverCalls['load'];
    _fm98_fmp_unload: DriverCalls['unload'];
    _fm98_fmp_set_core: DriverCalls['set_core'];
    _fm98_fmp_core: DriverCalls['core'];
    _fm98_fmp_pcm_name: DriverCalls['pcm_name'];
    _fm98_fmp_pcm_status: DriverCalls['pcm_status'];
    _fm98_fmp_load_pcm: DriverCalls['load_pcm'];
    _fm98_fmp_render: DriverCalls['render'];
    _fm98_fmp_skip: DriverCalls['skip'];
    _fm98_fmp_measure: DriverCalls['measure'];
    _fm98_fmp_text: DriverCalls['text'];
    _fm98_fmp_tone_count: DriverCalls['tone_count'];
    _fm98_fmp_tone: DriverCalls['tone'];
    _fm98_fmp_set_mask: DriverCalls['set_mask'];
    _fm98_fmp_state: DriverCalls['state'];
}

/** 'kss-mbm' is the KSS engine told the song is MoonBlaster's (its format has no mark: the page knows it by the extension). */
/** The KSS module: the same calls as `fm98_kss_*`, and the song is told to be MoonBlaster's by `fm98_kss_load_mbm`. */
export interface KssModule extends Fm98Module {
    _fm98_kss_load: DriverCalls['load'];
    _fm98_kss_load_mbm: DriverCalls['load'];
    _fm98_kss_unload: DriverCalls['unload'];
    _fm98_kss_set_core: DriverCalls['set_core'];
    _fm98_kss_core: DriverCalls['core'];
    _fm98_kss_pcm_name: DriverCalls['pcm_name'];
    _fm98_kss_pcm_status: DriverCalls['pcm_status'];
    _fm98_kss_load_pcm: DriverCalls['load_pcm'];
    _fm98_kss_render: DriverCalls['render'];
    _fm98_kss_skip: DriverCalls['skip'];
    _fm98_kss_measure: DriverCalls['measure'];
    _fm98_kss_text: DriverCalls['text'];
    _fm98_kss_tone_count: DriverCalls['tone_count'];
    _fm98_kss_tone: DriverCalls['tone'];
    _fm98_kss_set_mask: DriverCalls['set_mask'];
    _fm98_kss_state: DriverCalls['state'];
}

export type FmDriver = 'pmd' | 'fmp' | 'kss' | 'kss-mbm';

const DRIVER_CALLS = ['load', 'unload', 'set_core', 'core', 'pcm_name', 'pcm_status', 'load_pcm', 'render', 'skip', 'measure', 'text', 'tone_count', 'tone', 'set_mask', 'state'] as const;

/** The driver's calls of a module, found by name (`_fm98_<driver>_<call>`); a module that lacks one is not that driver's engine. */
function driverCalls(module: PmdModule | FmpModule | KssModule, driver: FmDriver): DriverCalls {
    const table = module as unknown as Record<string, unknown>;
    const calls: Record<string, unknown> = {};
    const prefix = driver === 'kss-mbm' ? 'kss' : driver;
    for (const name of DRIVER_CALLS) {
        const call = table[`_fm98_${prefix}_${name === 'load' && driver === 'kss-mbm' ? 'load_mbm' : name}`];
        if (typeof call !== 'function') throw new FmEngineError('internal', `the module has no fm98_${prefix}_${name}`);
        calls[name] = call;
    }
    return calls as unknown as DriverCalls;
}

/** Return codes of wrapper.c. */
const CODE_OF: Record<number, FmErrorCode> = {
    [-1]: 'state', [-2]: 'size', [-3]: 'format', [-4]: 'nomem', [-5]: 'arg', [-6]: 'unsupported', [-7]: 'stalled',
};

function fail(call: string, result: number): never {
    throw new FmEngineError(CODE_OF[result] ?? 'internal', `${call} gave ${result}`);
}

/** The slots a song's files go in (wrapper.c: 0 PPC, 1 PPZ1, 2 PPZ2, 3 PPS, and 4 the voice file a song with no tone table leans on: PMD only, FMP's module says no slot 4). */
const FILE_SLOTS = [0, 1, 2, 3, 4];
/** The cores, in the numbers of fm98_pmd_set_core. */
const CORES: FmCore[] = ['libopna', 'ymfm'];
const NAME_BYTES_MAX = 16;
const TEXT_BYTES_MAX = 1024;
const TEXT_LINES_MAX = 256;
const STATUS: FmCompanion['status'][] = ['needed', 'needed', 'loaded', 'broken', 'unsupported'];

function readPmdLayout(module: Fm98Module): PmdLayout {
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
    readonly #m: Fm98Module;
    /** The driver's calls (`fm98_pmd_*` or `fm98_fmp_*`). */
    readonly #d: DriverCalls;
    readonly #driver: FmDriver;
    readonly #statePtr: number;
    readonly #textPtr: number;
    readonly #pcmPtr: number;
    readonly #tonePtr: number;
    readonly #scratchPtr: number;

    constructor(module: PmdModule | FmpModule | KssModule, driver: FmDriver = 'pmd') {
        this.#m = module;
        this.#d = driverCalls(module, driver);
        this.#driver = driver;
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
        if (rhythmRom !== undefined) this.#setRhythmRom(rhythmRom);
        if (core) this.#setCore(core);
        const loaded = this.#withBytes(song, (p) => this.#d.load(p, song.length));
        if (loaded < 0) fail(`fm98_${this.#driver}_load`, loaded);
        for (const file of files) {
            // a broken file is not a failure of the song: its status says so, and the song plays without it
            this.#withBytes(file.bytes, (p) => this.#d.load_pcm(file.slot, p, file.bytes.length));
        }
        return { text: this.#textLines(), tones: this.#tones(), companions: this.#companions(), core: this.#core() };
    }

    /** The cores the engine has set: the ones the song that is loaded now plays on (a core is not changed while a song is loaded). */
    #core(): FmCoreInfo {
        return { chip: CORES[this.#d.core(0)] ?? 'ymfm', ssg: CORES[this.#d.core(1)] ?? 'libopna' };
    }

    /** The engine takes a core only when no song is loaded: the song that is loaded is dropped first (a load follows at once). */
    #setCore(choice: FmCoreChoice): void {
        const current = this.#core();
        const chip = choice.chip ?? current.chip;
        const ssg = choice.ssg ?? (chip === 'libopna' ? 'libopna' : current.ssg);
        this.#d.unload();
        const result = this.#d.set_core(CORES.indexOf(chip), CORES.indexOf(ssg));
        if (result < 0) fail(`fm98_${this.#driver}_set_core`, result);
    }

    #setRhythmRom(rom: Uint8Array | null): void {
        const m = this.#m;
        const result = rom === null ? m._fm98_set_rhythm_rom(0, 0) : this.#withBytes(rom, (p) => m._fm98_set_rhythm_rom(p, rom.length));
        if (result < 0) fail('fm98_set_rhythm_rom', result);
    }

    #textLines(): (Uint8Array | null)[] {
        const lines: (Uint8Array | null)[] = [];
        for (let line = 0; line < TEXT_LINES_MAX; line++) {
            const n = this.#d.text(line, this.#textPtr, TEXT_BYTES_MAX);
            lines.push(n < 0 ? null : this.#m.HEAPU8.slice(this.#textPtr, this.#textPtr + Math.min(n, TEXT_BYTES_MAX)));
        }
        while (lines.length > 0 && lines[lines.length - 1] === null) lines.pop();
        return lines;
    }

    #tones(): Uint32Array[] {
        const m = this.#m;
        const count = this.#d.tone_count();
        const tones: Uint32Array[] = [];
        for (let i = 0; i < count; i++) {
            if (this.#d.tone(i, this.#tonePtr) < 0) break;
            tones.push(m.HEAPU32.slice(this.#tonePtr >> 2, (this.#tonePtr >> 2) + this.layout.toneWords));
        }
        return tones;
    }

    #companions(): FmCompanion[] {
        const m = this.#m;
        const found: FmCompanion[] = [];
        for (const slot of FILE_SLOTS) {
            const status = this.#d.pcm_status(slot);
            if (status <= 0) continue;
            const n = this.#d.pcm_name(slot, this.#scratchPtr, NAME_BYTES_MAX);
            if (n < 0) continue;
            found.push({ slot, nameBytes: m.HEAPU8.slice(this.#scratchPtr, this.#scratchPtr + Math.min(n, NAME_BYTES_MAX)), status: STATUS[status] ?? 'needed' });
        }
        return found;
    }

    render(frames: number): Int16Array {
        if (!Number.isInteger(frames) || frames <= 0 || frames > this.renderMaxFrames) throw new FmEngineError('arg', `render of ${frames} frames`);
        const result = this.#d.render(this.#pcmPtr, frames);
        if (result < 0) fail(`fm98_${this.#driver}_render`, result);
        const start = this.#pcmPtr >> 1;
        return this.#m.HEAP16.subarray(start, start + frames * 2);
    }

    skip(frames: number): void {
        if (!Number.isInteger(frames) || frames <= 0 || frames > this.skipMaxFrames) throw new FmEngineError('arg', `skip of ${frames} frames`);
        const result = this.#d.skip(frames);
        if (result < 0) fail(`fm98_${this.#driver}_skip`, result);
    }

    state(): Uint32Array {
        const result = this.#d.state(this.#statePtr, this.layout.stateWords);
        if (result < 0) fail(`fm98_${this.#driver}_state`, result);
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
            const result = this.#d.measure(loops, maxTicks, out);
            if (result < 0) fail(`fm98_${this.#driver}_measure`, result);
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
        this.#d.set_mask(mask.opna >>> 0, mask.ppz8 >>> 0);
    }

    unload(): void {
        this.#d.unload();
    }
}
