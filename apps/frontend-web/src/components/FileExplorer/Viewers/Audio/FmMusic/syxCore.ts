/* The core of the SysEx voice engine: the Emscripten module of apps/fm-audio/syx (msfa's DX7 and ymfm's OPZ behind the `fm98_syx_*` calls of wrapper.cpp)
   in the shape the Worker's session uses (engineCore.ts), for an engine that has voices and keys and no song (fm-music-viewer-f14a-2026-11-15.md).

   A file is the bank: `load` reads it (syxParse.ts) and starts the synthesizer of the bank's machine with its first voice. The keys and the choice of a voice
   come as `input`. There is no end and no length (`measure` says the length is not known, and the loop count is always 0), nothing to seek in (`skip` is
   refused), and the blocks are small (1,024 frames) and made only a tenth of a second ahead, so that a key is heard soon after it is pressed.

   The module's buffers (the PCM, the state, the voice) are `fm98_alloc`'s, made once when the core is made and kept for as long as the Worker lives (a Worker is ended
   with its module, so nothing is freed; the module hands out 16 buffers at most and takes back only what it gave). What the page gives is made right before the module
   sees it (the voice's fields are clamped in syxVoice.ts) and the module checks it again. */

import { FmEngineError, type FmEngineCore } from './engineCore';
import type { FmErrorCode, FmInput, FmMeasure, FmSongInfo } from './engine-protocol';
import { parseSyx, type SyxBank } from './syxParse';
import { SYX_STATE_WORDS } from './syxState';
import type { SyxFamily } from './syxSniff';
import { VOICE_BYTES } from './syxVoice';

export interface SyxModule {
    HEAPU8: Uint8Array;
    HEAP16: Int16Array;
    HEAPU32: Uint32Array;
    _fm98_syx_layout(index: number): number;
    _fm98_alloc(length: number): number;
    _fm98_free(pointer: number): number;
    _fm98_syx_start(kind: number): number;
    _fm98_syx_set_voice(pointer: number, length: number): number;
    _fm98_syx_note_on(note: number, velocity: number): number;
    _fm98_syx_note_off(note: number): number;
    _fm98_syx_all_off(): number;
    _fm98_syx_render(pointer: number, frames: number): number;
    _fm98_syx_state(pointer: number, capWords: number): number;
}

/** wrapper.cpp's return codes. */
const CODE_OF: Record<number, FmErrorCode> = { [-1]: 'state', [-2]: 'size', [-3]: 'format', [-4]: 'nomem', [-5]: 'arg' };

function fail(call: string, result: number): never {
    throw new FmEngineError(CODE_OF[result] ?? 'internal', `${call} gave ${result}`);
}

const KIND: Record<SyxFamily, number> = { dx7: 0, tx81z: 1 };
/** The most the page asks the module to render at once: a block (1,024 frames is 23 ms at 44.1 kHz). */
const RENDER_FRAMES = 1024;
/** How far ahead the session makes blocks: a key is heard after what is made already. */
const AHEAD_SEC = 0.1;
const NO_MEASURE: FmMeasure = { result: 'budget', frames: 0, loopFrame: null };

export class SyxCore implements FmEngineCore {
    readonly sampleRate: number;
    readonly renderMaxFrames = RENDER_FRAMES;
    readonly skipMaxFrames = 1;
    readonly aheadSec = AHEAD_SEC;
    readonly #m: SyxModule;
    readonly #family: SyxFamily;
    readonly #statePtr: number;
    readonly #pcmPtr: number;
    readonly #voicePtr: number;
    #bank: SyxBank | null = null;

    constructor(module: SyxModule, family: SyxFamily) {
        this.#m = module;
        this.#family = family;
        const alloc = (bytes: number): number => {
            const pointer = module._fm98_alloc(bytes);
            if (!pointer) throw new FmEngineError('nomem', `fm98_alloc refused ${bytes} bytes`);
            return pointer;
        };
        this.#statePtr = alloc(SYX_STATE_WORDS * 4);
        this.#pcmPtr = alloc(RENDER_FRAMES * 4);
        this.#voicePtr = alloc(VOICE_BYTES);
        // the module says the largest render and the words of the state it has: this core is for the module it was built with
        if (module._fm98_syx_layout(0) < RENDER_FRAMES || module._fm98_syx_layout(1) !== SYX_STATE_WORDS || module._fm98_syx_layout(2) !== VOICE_BYTES) {
            throw new FmEngineError('internal', 'the module does not have the layout this core was written for');
        }
        const rate = module._fm98_syx_start(KIND[family]);
        if (rate < 0) fail('fm98_syx_start', rate);
        this.sampleRate = rate;
    }

    // a bank names no files, has no rhythm and no core to choose: the session's other arguments are not read
    load(song: Uint8Array): FmSongInfo {
        const parsed = parseSyx(song);
        if (!parsed.ok) throw new FmEngineError(parsed.reason === 'tooLarge' ? 'size' : 'format', `not a bank of voices: ${parsed.reason}`);
        if (parsed.bank.family !== this.#family) throw new FmEngineError('format', `the bank is for the ${parsed.bank.family}, this core plays the ${this.#family}`);
        const rate = this.#m._fm98_syx_start(KIND[this.#family]);
        if (rate < 0) fail('fm98_syx_start', rate);
        this.#bank = null;
        this.#select(parsed.bank, 0);
        this.#bank = parsed.bank;
        return { text: [], tones: [], companions: [] };
    }

    #select(bank: SyxBank, index: number): void {
        const voice = bank.voices[index]?.voice;
        if (!voice) throw new FmEngineError('arg', `no voice ${index}`);
        this.#m.HEAPU8.set(voice.packed, this.#voicePtr);
        const result = this.#m._fm98_syx_set_voice(this.#voicePtr, VOICE_BYTES);
        if (result < 0) fail('fm98_syx_set_voice', result);
    }

    input(input: FmInput): void {
        const bank = this.#bank;
        if (!bank) throw new FmEngineError('state', 'no bank is loaded');
        let result = 0;
        switch (input.kind) {
            case 'voice':
                if (!Number.isInteger(input.index) || input.index < 0 || input.index >= bank.voices.length) throw new FmEngineError('arg', `no voice ${input.index}`);
                this.#select(bank, input.index);
                return;
            case 'note-on':
                if (!Number.isInteger(input.note) || !Number.isInteger(input.velocity)) throw new FmEngineError('arg', 'a key is whole numbers');
                result = this.#m._fm98_syx_note_on(input.note, input.velocity);
                break;
            case 'note-off':
                if (!Number.isInteger(input.note)) throw new FmEngineError('arg', 'a key is a whole number');
                result = this.#m._fm98_syx_note_off(input.note);
                break;
            case 'all-off':
                result = this.#m._fm98_syx_all_off();
                break;
        }
        if (result < 0) fail(`fm98_syx_${input.kind.replace('-', '_')}`, result);
    }

    render(frames: number): Int16Array {
        if (!Number.isInteger(frames) || frames <= 0 || frames > RENDER_FRAMES) throw new FmEngineError('arg', `render of ${frames} frames`);
        const result = this.#m._fm98_syx_render(this.#pcmPtr, frames);
        if (result < 0) fail('fm98_syx_render', result);
        const start = this.#pcmPtr >> 1;
        return this.#m.HEAP16.subarray(start, start + frames * 2);
    }

    /** There is nothing to skip to: a keyboard has no time. (The page does not seek; a call that does is refused.) */
    skip(): void {
        throw new FmEngineError('unsupported', 'a bank of voices has no time to skip');
    }

    state(): Uint32Array {
        const result = this.#m._fm98_syx_state(this.#statePtr, SYX_STATE_WORDS);
        if (result < 0) fail('fm98_syx_state', result);
        return this.#m.HEAPU32.slice(this.#statePtr >> 2, (this.#statePtr >> 2) + SYX_STATE_WORDS);
    }

    loopCount(state: Uint32Array): number {
        return state[0];
    }

    measure(): FmMeasure {
        return NO_MEASURE;
    }

    setMask(): void {
        // a keyboard has no channels to mute
    }

    unload(): void {
        this.#bank = null;
    }
}
