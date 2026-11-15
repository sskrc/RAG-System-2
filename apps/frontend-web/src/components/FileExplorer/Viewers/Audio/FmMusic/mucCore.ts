/* The core of the MUCOM88 MML engine, in the shape the Worker's session uses (engineCore.ts).

   The module is apps/fm-audio/muc: ymfm's YM2608 behind the host, and nothing else. The compiler (mucCompile.ts) and the sequencer
   (mucPlayer.ts) are TypeScript, and this is where they meet the chip: the sequencer's register writes go to the module, and the PCM the
   chip makes of them comes back. The page's clock is the number of frames rendered: a tick of the song is at a frame, the writes of that
   tick are made when that many frames have been taken, and the chip's own time (which a write advances: the host's busy time) never
   moves a tick.

   The state words are laid out as the PMD engine's are (apps/fm-audio/common/fm98_common.h, pmdState.ts), so the screen of PMD, which reads
   the words, shows this engine too: the tracks, the drums, the SSG parts, the six FM channels' tones as the chip has them.

   Every refusal is a FmEngineError: a file that is not MML is 'format', one too large 'size'; a chip asked for more time than the host holds
   is 'stalled'. A load that is refused leaves no song. */

import { FmEngineError, type FmEngineCore } from './engineCore';
import type { FmFile, FmMask, FmMeasure, FmSongInfo } from './engine-protocol';
import { compileMuc, MUC_PARTS, MucFormatError, type MucProgram, type MucTone } from './mucCompile';
import { CHIP_FRAME_RATE, MucPlayer, TAIL_FRAMES, type ChipSink } from './mucPlayer';
import { PMD_LAYOUT_KEYS, type PmdLayout } from './pmdState';

/** What the module has as Emscripten makes it (`-sMODULARIZE -sEXPORT_ES6`); only what is used here. */
export interface MucModule {
    HEAPU8: Uint8Array;
    HEAP16: Int16Array;
    _fm98_sample_rate(): number;
    _fm98_muc_api_version(): number;
    _fm98_muc_render_max(): number;
    _fm98_muc_rom_size(): number;
    _fm98_muc_regs_size(): number;
    _fm98_muc_rom_ptr(): number;
    _fm98_muc_pcm_ptr(): number;
    _fm98_muc_regs_ptr(): number;
    _fm98_muc_set_rom(present: number): void;
    _fm98_muc_reset(mask: number): void;
    _fm98_muc_set_mask(mask: number): void;
    _fm98_muc_set_untimed(untimed: number): void;
    _fm98_muc_write(reg: number, val: number): void;
    _fm98_muc_render(frames: number, keep: number): number;
    _fm98_muc_level(which: number): number;
    _fm98_muc_drums_playing(): number;
}

// The state is the PMD engine's layout (fm98_common.h): 32 header words, 21 tracks of 16, 6 drums of 4, 3 SSG parts of 16, 6 tones of 44.
const HEADER_WORDS = 32;
const TRACK_OFF = HEADER_WORDS;
const TRACK_STRIDE = 16;
const TRACK_COUNT = 21;
const DRUM_OFF = TRACK_OFF + TRACK_STRIDE * TRACK_COUNT;
const DRUM_STRIDE = 4;
const SSG_OFF = DRUM_OFF + DRUM_STRIDE * 6;
const SSG_STRIDE = 16;
const TONE_OFF = SSG_OFF + SSG_STRIDE * 3;
const TONE_WORDS = 44;
const STATE_WORDS = TONE_OFF + TONE_WORDS * 6;

/** The PMD state's track of each part (pmdState.ts PMD_TRACK): FM1..FM6 are 0 1 2 6 7 8, SSG 9 10 11, the ADPCM 12. The rhythm has none. */
const TRACK_OF_PART: Readonly<Record<string, number>> = { A: 0, B: 1, C: 2, H: 6, I: 7, J: 8, D: 9, E: 10, F: 11, K: 12 };
/** The host's meter of each part: FM 0..5, SSG 6..8, the ADPCM 9. */
const LEVEL_OF_PART: Readonly<Record<string, number>> = { A: 0, B: 1, C: 2, H: 3, I: 4, J: 5, D: 6, E: 7, F: 8, K: 9 };

/** The numbers the page's reader takes (pmdState.ts). */
export const MUC_LAYOUT: PmdLayout = {
    stateWords: STATE_WORDS, headerWords: HEADER_WORDS, trackOff: TRACK_OFF, trackStride: TRACK_STRIDE, trackCount: TRACK_COUNT,
    drumOff: DRUM_OFF, drumStride: DRUM_STRIDE, ssgOff: SSG_OFF, ssgStride: SSG_STRIDE, toneOff: TONE_OFF, toneWords: TONE_WORDS, toneCount: 6,
    songMax: 0, ppcMax: 0, bankMax: 0, renderMax: 4096, skipMax: 5 * CHIP_FRAME_RATE, romSize: 8192, poolMax: 0, measureMaxTicks: 50000,
};
// every key the reader names is there
for (const key of PMD_LAYOUT_KEYS) if (!(key in MUC_LAYOUT)) throw new Error(`MUC_LAYOUT lacks ${key}`);

const NULL_SINK: ChipSink = { write: () => undefined };

/** The song's text lines (UTF-8 here, not Shift_JIS): 0 title, 1 composer, 2 author, 3 the comment, then one line for each thing the compiler said. */
export const MUC_TEXT = { title: 0, composer: 1, author: 2, comment: 3, diagnostics: 4 } as const;

const encoder = new TextEncoder();
const bytesOf = (text: string): Uint8Array => encoder.encode(text.slice(0, 1024));

/** What the compiler said, as the lines of the song's text: `kind TAB line TAB column TAB code TAB argument`. */
export function diagnosticLines(program: MucProgram): Uint8Array[] {
    const lines = program.diags.map((d) => bytesOf(`${d.kind}\t${d.line}\t${d.col}\t${d.code}\t${d.arg ?? ''}`));
    if (program.diagsDropped > 0) lines.push(bytesOf(`info\t0\t0\tmore\t${program.diagsDropped}`));
    return lines;
}

function toneRecord(number: number, tone: MucTone): Uint32Array {
    const words = new Uint32Array(TONE_WORDS);
    words[0] = number;
    words[1] = tone.alg;
    words[2] = tone.fb;
    // the chip's order of the slots: operators 1, 3, 2, 4
    [0, 2, 1, 3].forEach((logical, slot) => {
        const op = tone.ops[logical];
        const o = 3 + 10 * slot;
        words.set([op.ar, op.dr, op.sr, op.rr, op.sl, op.tl, op.ks, op.ml, op.dt, op.am], o);
    });
    return words;
}

export interface MucCoreOptions {
    /** Called with every register write the sequencer makes and the frame it is made at (for tests). */
    onWrite?: (frame: number, reg: number, val: number) => void;
}

export class MucCore implements FmEngineCore {
    readonly sampleRate: number;
    readonly renderMaxFrames: number;
    readonly skipMaxFrames: number;
    readonly layout: PmdLayout = MUC_LAYOUT;
    readonly #m: MucModule;
    readonly #options: MucCoreOptions;
    readonly #pcm: Int16Array;
    #program: MucProgram | null = null;
    #player: MucPlayer | null = null;
    #mask = 0;
    /** The frames taken since the song was loaded, and the frame of the next tick. */
    #pos = 0;
    #nextTick = 0;
    #romSet = false;

    constructor(module: MucModule, options: MucCoreOptions = {}) {
        this.#m = module;
        this.#options = options;
        this.sampleRate = module._fm98_sample_rate();
        this.renderMaxFrames = module._fm98_muc_render_max();
        this.skipMaxFrames = 5 * this.sampleRate;
        this.#pcm = new Int16Array(this.renderMaxFrames * 2);
        if (this.sampleRate !== CHIP_FRAME_RATE) throw new FmEngineError('internal', `the chip makes ${this.sampleRate} frames a second`);
    }

    get program(): MucProgram | null { return this.#program; }

    #sink(): ChipSink {
        const m = this.#m;
        const onWrite = this.#options.onWrite;
        return {
            write: (reg, val) => {
                onWrite?.(this.#pos, reg, val);
                m._fm98_muc_write(reg, val);
            },
        };
    }

    load(song: Uint8Array, files: FmFile[], rhythmRom: Uint8Array | null | undefined): FmSongInfo {
        void files;
        const m = this.#m;
        // the rhythm's image: absent leaves what is set, null is none
        if (rhythmRom !== undefined) {
            if (rhythmRom && rhythmRom.length === m._fm98_muc_rom_size()) {
                const at = m._fm98_muc_rom_ptr();
                m.HEAPU8.set(rhythmRom, at);
                this.#romSet = true;
            } else {
                this.#romSet = false;
            }
            m._fm98_muc_set_rom(this.#romSet ? 1 : 0);
        }
        this.unload();
        let program: MucProgram;
        try {
            program = compileMuc(song);
        } catch (error) {
            if (error instanceof MucFormatError) throw new FmEngineError(error.code, error.message);
            throw error;
        }
        m._fm98_muc_reset(this.#mask);
        const player = new MucPlayer(program, this.#sink());
        // the setup of the chip makes no time: the song starts at frame 0
        m._fm98_muc_set_untimed(1);
        player.start();
        m._fm98_muc_set_untimed(0);
        this.#program = program;
        this.#player = player;
        this.#pos = 0;
        this.#nextTick = 0;
        const tags = program.tags;
        const text: (Uint8Array | null)[] = [
            bytesOf(tags.title ?? ''), bytesOf(tags.composer ?? ''), bytesOf(tags.author ?? ''), bytesOf(tags.comment ?? ''),
            ...diagnosticLines(program),
        ];
        const tones = [...program.tones.entries()].sort((a, b) => a[0] - b[0]).map(([number, tone]) => toneRecord(number, tone));
        return { text, tones, companions: [] };
    }

    /** Takes `frames` frames from the chip, making the song's ticks at their frames. Into the block when `keep`. */
    #advance(frames: number, keep: boolean): void {
        const player = this.#player;
        if (!player) throw new FmEngineError('state', 'no song');
        const m = this.#m;
        let done = 0;
        while (done < frames) {
            if (this.#pos === this.#nextTick) {
                player.runTick();
                this.#nextTick = player.frame;
            }
            const n = Math.min(frames - done, this.#nextTick - this.#pos, this.renderMaxFrames);
            const result = m._fm98_muc_render(n, keep ? 1 : 0);
            if (result === -2) {
                this.#player = null;
                throw new FmEngineError('stalled', 'the chip was asked for more time than it holds');
            }
            if (result < 0) throw new FmEngineError('arg', `render of ${n} frames`);
            if (keep) {
                const at = m._fm98_muc_pcm_ptr() >> 1;
                this.#pcm.set(m.HEAP16.subarray(at, at + n * 2), done * 2);
            }
            this.#pos += n;
            done += n;
        }
    }

    render(frames: number): Int16Array {
        if (!Number.isInteger(frames) || frames <= 0 || frames > this.renderMaxFrames) throw new FmEngineError('arg', `render of ${frames} frames`);
        this.#advance(frames, true);
        return this.#pcm.subarray(0, frames * 2);
    }

    skip(frames: number): void {
        if (!Number.isInteger(frames) || frames <= 0 || frames > this.skipMaxFrames) throw new FmEngineError('arg', `skip of ${frames} frames`);
        this.#advance(frames, false);
    }

    /** The registers the chip has as FM channel `c`'s tone, as a PMD tone record (what the screen shows as the channel's tone). */
    #chipTone(c: number, id: number, regs: Uint8Array, out: Uint32Array, at: number): void {
        const base = c < 3 ? 0 : 0x100;
        const ch = c % 3;
        const reg = (r: number): number => regs[base + r + ch];
        out[at] = id;
        out[at + 1] = reg(0xb0) & 7;
        out[at + 2] = (reg(0xb0) >> 3) & 7;
        for (let slot = 0; slot < 4; slot++) {
            const off = slot * 4;
            const o = at + 3 + 10 * slot;
            const dtml = reg(0x30 + off);
            const ksar = reg(0x50 + off);
            const amdr = reg(0x60 + off);
            const slrr = reg(0x80 + off);
            out[o] = ksar & 31;
            out[o + 1] = amdr & 31;
            out[o + 2] = reg(0x70 + off) & 31;
            out[o + 3] = slrr & 15;
            out[o + 4] = slrr >> 4;
            out[o + 5] = reg(0x40 + off) & 127;
            out[o + 6] = ksar >> 6;
            out[o + 7] = dtml & 15;
            out[o + 8] = (dtml >> 4) & 7;
            out[o + 9] = amdr >> 7;
        }
    }

    state(): Uint32Array {
        const player = this.#player;
        const program = this.#program;
        if (!player || !program) throw new FmEngineError('state', 'no song');
        const m = this.#m;
        const words = new Uint32Array(STATE_WORDS);
        const signed = new Int32Array(words.buffer);
        const ended = player.ended;
        words[1] = 1 | (ended ? 0 : 2) | (program.tones.size > 0 ? 16 : 0) | (player.anyStalled ? 64 : 0);
        words[2] = player.loopCountAt(this.#pos);
        words[3] = player.tb;
        words[7] = this.#pos >>> 0;
        words[8] = Math.floor(this.#pos / 2 ** 32);
        words[9] = 0;
        words[11] = this.#mask;
        // the meters are the peaks since the last read
        const levels = new Uint32Array(16);
        for (let i = 0; i < 16; i++) levels[i] = m._fm98_muc_level(i);
        const drumsPlaying = m._fm98_muc_drums_playing();
        const regs = m.HEAPU8.subarray(m._fm98_muc_regs_ptr(), m._fm98_muc_regs_ptr() + m._fm98_muc_regs_size());
        const toneOf = new Int32Array(6).fill(0);
        MUC_PARTS.forEach((spec, index) => {
            const snap = player.snapshotOf(index);
            if (!snap) return;
            if (spec.kind === 'rhythm') {
                words[30] = snap.rhythmUsed ? 1 : 0;
                return;
            }
            const track = TRACK_OF_PART[spec.letter];
            const o = TRACK_OFF + TRACK_STRIDE * track;
            words[o] = snap.playing ? 1 : 0;
            words[o + 3] = snap.ticksLeft;
            const key = snap.key;
            words[o + 4] = key < 0 ? 0xff : Math.min(7, Math.floor(key / 12)) * 16 + (key % 12);
            words[o + 5] = words[o + 4];
            words[o + 6] = snap.tone < 0 ? 0 : snap.tone;
            words[o + 7] = snap.volume;
            words[o + 8] = snap.gate;
            signed[o + 9] = snap.detune;
            words[o + 10] = 0xf;
            words[o + 11] = snap.mixer & 1;
            words[o + 12] = (snap.mixer >> 1) & 1;
            words[o + 14] = levels[LEVEL_OF_PART[spec.letter]];
            words[o + 15] = snap.pan;
            if (spec.kind === 'fm') toneOf[spec.channel] = snap.tone < 0 ? 0 : snap.tone;
            if (spec.kind === 'ssg') {
                const s = SSG_OFF + SSG_STRIDE * spec.channel;
                words[s] = 1;
                words.set([snap.env[1], snap.env[2], snap.env[4], snap.env[5]], s + 1);
                words[s + 5] = snap.env[3];
                words[s + 6] = snap.env[0];
                words[s + 9] = snap.chipVolume;
                words[s + 10] = snap.mixer;
                words[s + 11] = snap.volume;
                words[s + 12] = snap.chipPeriod;
                words[s + 13] = snap.chipVolume;
                words[s + 14] = ((snap.mixer & 1) !== 0 ? 0 : 1) | ((snap.mixer & 2) !== 0 ? 0 : 2);
            }
        });
        for (let d = 0; d < 6; d++) {
            const o = DRUM_OFF + DRUM_STRIDE * d;
            words[o] = levels[10 + d];
            words[o + 1] = (drumsPlaying >> d) & 1;
            words[o + 2] = 1;
            words[o + 3] = 1;
        }
        for (let c = 0; c < 6; c++) this.#chipTone(c, toneOf[c], regs, words, TONE_OFF + TONE_WORDS * c);
        return words;
    }

    loopCount(state: Uint32Array): number {
        return state[2];
    }

    measure(loops: number, maxTicks: number): FmMeasure {
        const program = this.#program;
        if (!program) throw new FmEngineError('state', 'no song');
        if (!Number.isInteger(loops) || loops < 1 || !Number.isInteger(maxTicks) || maxTicks < 1) throw new FmEngineError('arg', 'measure');
        const sim = new MucPlayer(program, NULL_SINK);
        sim.start();
        let loopFrame: number | null = null;
        for (let t = 0; t < maxTicks; t++) {
            const at = sim.frame;
            sim.runTick();
            if (loopFrame === null && sim.loops >= 1) loopFrame = at;
            if (sim.loops >= loops) return { result: 'loops', frames: at, loopFrame };
            if (sim.endedFrame >= 0) return { result: 'ended', frames: sim.endedFrame + TAIL_FRAMES, loopFrame };
        }
        return { result: 'budget', frames: sim.frame, loopFrame };
    }

    setMask(mask: FmMask): void {
        this.#mask = mask.opna & 0xffff;
        this.#m._fm98_muc_set_mask(this.#mask);
    }

    unload(): void {
        this.#player = null;
        this.#program = null;
    }
}
