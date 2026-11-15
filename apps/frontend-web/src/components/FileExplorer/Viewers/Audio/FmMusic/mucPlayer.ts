/* The sequencer of the MUCOM88 MML engine: a compiled program (mucCompile.ts) in, the register writes of a YM2608 out.

   This is the driver the original is, written for this page. It does not run MUCOM88's driver and has none of its code; what it does is what
   the MML reference says each command means, with the numbers the reference does not give chosen here. Every such number is a named
   constant below and is listed, with the reason, in fm-music-viewer-f14c-2026-11-15.md. THE SOUND IS NOT THE ORIGINAL'S: the quantize (q), the
   software LFO, the SSG's envelope and the volume tables are our approximations.

   Time. One tick is one clock of the song (a whole note is C clocks, 128 by default) and one tick of the chip's timer B: 16 * (256 - t)
   frames of the chip (the chip's frame is 55466.67 Hz: the page's PCM has that rate). `t` is the number of the song's `t` command (or `T`,
   which compiles to it). `runTick` does everything the parts do at one tick and writes the registers through a sink; the page's core
   renders PCM until the next tick, and this does not know about audio at all, so the same code measures a song's length without a chip.

   The song is a stranger's, so it runs under budgets: a part may run PART_OPS_PER_TICK operations in a tick; the song WORK_BASE +
   WORK_PER_TICK * ticks in all (a loop of zero length nested deep spends them and the part, then the song, is cut: `stalled`); a tick makes
   at most WRITES_PER_TICK register writes. A part that wraps to its loop point twice with no note or rest in between has nothing to do for
   ever and is ended. */

import {
    FLAG_ECHO,
    FLAG_SLUR,
    MUC_PARTS,
    OP,
    type MucPartProgram,
    type MucProgram,
    type MucTone,
} from './mucCompile';

export interface ChipSink {
    write(reg: number, val: number): void;
}

/** The chip's frames per second: the host's, and so the page's PCM's. */
export const CHIP_FRAME_RATE = 55467;
/** The sound is let ring this long after the last part ends, and then the song is over. */
export const TAIL_FRAMES = 2 * CHIP_FRAME_RATE;
/** What timer B is when the song sets no tempo (ours: the reference gives none). About 116 beats a minute at C128. */
export const DEFAULT_TIMER_B = 200;
export const PART_OPS_PER_TICK = 20000;
const WORK_BASE = 100000;
const WORK_PER_TICK = 256;
export const WRITES_PER_TICK = 512;
const LOOP_STACK = 16;

/** Ours: the volume the parts start with (the reference gives no default). */
const DEFAULT_VOLUME = 12;
/** Ours: the octave a part starts in (the reference: o6). */
const DEFAULT_OCTAVE = 6;
/** Ours: one volume step (v 0..15) of an FM channel is this many steps of the carrier's total level (0.75 dB each); v 0 is the total level 127. */
const FM_TL_PER_STEP = 4;
/** Ours: the soft LFO's unit on an SSG channel is this many to a step of the tone period (an FM channel's is one step of the F-number). */
const SSG_LFO_DIVISOR = 8;
/** Ours: one unit of an envelope rate (E: AR DR SR RR, 0..255) is this much of 1/4 of a level (0..255) at each tick; 255 is at once. */
const ENV_QUARTERS = 1;

/** The F-numbers of the notes C to B in octave 4 (block 4) of a YM2608 at 7987200 Hz: round(f * 2^21 / (55466.667 * 2^4)), with A4 = 440 Hz. */
const FNUM_OCTAVE_4 = [618, 655, 694, 735, 779, 825, 874, 926, 981, 1040, 1102, 1167];
/** The SSG tone periods of C to B in octave 0 (the chip's clock 1996800 Hz / (16 * f)); octave n is this shifted right n times, rounded. */
const SSG_PERIOD_OCTAVE_0 = [7632, 7204, 6800, 6418, 6058, 5718, 5397, 5094, 4808, 4538, 4283, 4043];

/** The tone a part plays with when the song names none, or one the file does not define: four sine operators, a plain organ. Ours. */
const FALLBACK_TONE: MucTone = {
    fb: 0,
    alg: 7,
    ops: [
        { ar: 31, dr: 0, sr: 0, rr: 8, sl: 0, tl: 24, ks: 0, ml: 1, dt: 0, am: 0 },
        { ar: 31, dr: 0, sr: 0, rr: 8, sl: 0, tl: 40, ks: 0, ml: 2, dt: 0, am: 0 },
        { ar: 31, dr: 0, sr: 0, rr: 8, sl: 0, tl: 50, ks: 0, ml: 3, dt: 0, am: 0 },
        { ar: 31, dr: 0, sr: 0, rr: 8, sl: 0, tl: 60, ks: 0, ml: 4, dt: 0, am: 0 },
    ],
};

/** Which operators (in the diagrams' order) are carriers for each algorithm. */
const CARRIERS: readonly (readonly number[])[] = [[3], [3], [3], [3], [1, 3], [1, 2, 3], [1, 2, 3], [0, 1, 2, 3]];
/** The register offset of the operators 1, 2, 3, 4 of a channel (the chip's order is 1, 3, 2, 4). */
const SLOT_OFFSET = [0, 8, 4, 12];

const clamp = (value: number, low: number, high: number): number => (value < low ? low : value > high ? high : value);

const ENV_ATTACK = 0;
const ENV_DECAY = 1;
const ENV_SUSTAIN = 2;
const ENV_RELEASE = 3;

class Part {
    pc = 0;
    active = true;
    /** The part was cut for doing too much (it counts for nothing in the loop count). */
    stalled = false;
    ticksLeft = 0;
    gateLeft = 0;
    /** The key is held down (a note is sounding or being held by a slur or reverb). */
    held = false;
    /** The note now playing ends slurred: no key-off at its gate, and the next note does not key on again. */
    noteSlur = false;
    fresh = false;

    readonly loopStart = new Int32Array(LOOP_STACK);
    readonly loopLeft = new Int32Array(LOOP_STACK);
    sp = 0;
    loopPc = -1;
    wraps = 0;
    timedSinceWrap = false;
    /** The part has a timed operation at all (a part of tempo commands only does not take part in the loop count). */
    readonly counted: boolean;
    opsThisTick = 0;

    oct = DEFAULT_OCTAVE;
    vol = DEFAULT_VOLUME;
    q = 0;
    pan = 3;
    detune = 0;
    transpose = 0;
    /** The key of the note now playing, from C0 (the octave * 12 + the note + the transpose), or -1. */
    key = -1;
    /** The pitch now sounding in semitones from C0, a fraction in a portamento. */
    semi = 0;
    portaFrom = 0;
    portaDist = 0;
    portaLen = 0;
    portaAt = 0;
    porta = false;
    readonly hist: number[] = [];
    echoBack = 1;
    echoVolume = 0;
    reverbOn = false;
    reverbAmount = 0;
    reverbMode = 0;
    reverbActive = false;
    /** The note now playing is an echo (it is a step softer). */
    echoNow = false;

    lfoOn = false;
    lfoDelay = 0;
    lfoClock = 1;
    lfoAmp = 0;
    lfoSteps = 0;
    lfoT = 0;
    lfoValue = 0;
    lfoDir = 1;
    lfoN = 0;
    lfoLimit = 0;

    // FM
    toneNo = -1;
    tone: MucTone = FALLBACK_TONE;
    toneWritten = false;
    pms = 0;
    ams = 0;
    writtenVolume = -1;
    // SSG
    env = [255, 255, 255, 255, 0, 255];
    mixer = 1;
    envPhase = ENV_RELEASE;
    level4 = 0;
    chipVolume = -1;
    chipPeriod = 0;
    // pitch cache
    lastHi = -1;
    lastLo = -1;
    // rhythm
    mask = 0;
    rhyTotal = 63;
    rhyLevel = [31, 31, 31, 31, 31, 31];
    rhyPan = [3, 3, 3, 3, 3, 3];
    rhythmUsed = false;

    constructor(
        readonly spec: (typeof MUC_PARTS)[number],
        readonly prog: MucPartProgram,
    ) {
        let timed = false;
        const ops = prog.ops;
        for (let i = 0; i < ops.length; i++) {
            const code = ops.code(i);
            if (code === OP.NOTE || code === OP.REST || code === OP.PORTA) {
                timed = true;
                break;
            }
        }
        this.counted = prog.hasLoop && timed;
    }
}

export interface PartSnapshot {
    playing: boolean;
    /** The key held, from C0, or -1. */
    key: number;
    tone: number;
    volume: number;
    gate: number;
    detune: number;
    pan: number;
    keyOn: boolean;
    ticksLeft: number;
    lfo: boolean;
    reverb: boolean;
    stalled: boolean;
    /** SSG: the envelope (AL AR DR SL SR RR), the mixer bits (1 tone, 2 noise), the volume and the period on the chip. */
    env: readonly number[];
    mixer: number;
    chipVolume: number;
    chipPeriod: number;
    /** Rhythm: whether the part has played a drum. */
    rhythmUsed: boolean;
}

export class MucPlayer {
    readonly parts: Part[] = [];
    /** Timer B. */
    tb = DEFAULT_TIMER_B;
    ticks = 0;
    /** The frame at which the next tick is (the sum of the periods so far). */
    frame = 0;
    endedFrame = -1;
    stalled = false;
    firstLoopFrame = -1;
    private work = 0;
    private writes = 0;
    private mixerReg = 0xff;
    private lfoReg = 0;

    constructor(
        readonly program: MucProgram,
        private readonly sink: ChipSink,
    ) {
        MUC_PARTS.forEach((spec, index) => {
            const prog = program.parts[index];
            if (prog) this.parts.push(new Part(spec, prog));
        });
    }

    /** The registers the chip starts the song with. Written first, once. */
    start(): void {
        this.write(0x29, 0x80); // six channels (the OPNA's mode)
        this.write(0x07, 0xff);
        for (const reg of [0x08, 0x09, 0x0a]) this.write(reg, 0);
        for (const bits of [0, 1, 2, 4, 5, 6]) this.write(0x28, bits);
        this.write(0x10, 0xbf); // every drum off
        this.write(0x11, 0x3f);
        for (let d = 0; d < 6; d++) this.write(0x18 + d, 0xc0 | 31);
        for (let c = 0; c < 6; c++) this.write(c < 3 ? 0xb4 + c : 0x1b4 + c - 3, 0xc0);
    }

    get ended(): boolean { return this.parts.every((p) => !p.active); }

    /** The song, or a part of it, was cut for doing more work than its length allows. */
    get anyStalled(): boolean { return this.stalled || this.parts.some((p) => p.stalled); }

    /** Frames of one tick now. */
    get period(): number { return 16 * (256 - this.tb); }

    /** How many times the song has come back to its loop point: the fewest of the parts that have one. 0 when none of them has. */
    get loops(): number {
        let fewest = -1;
        for (const p of this.parts) {
            if (!p.counted || p.stalled) continue;
            if (fewest < 0 || p.wraps < fewest) fewest = p.wraps;
        }
        return fewest < 0 ? 0 : fewest;
    }

    /** The loop count the page sees: 255 once the song is over (every part ended and the tail has rung out). */
    loopCountAt(frame: number): number {
        if (this.endedFrame >= 0 && frame >= this.endedFrame + TAIL_FRAMES) return 255;
        return Math.min(254, this.loops);
    }

    private write(reg: number, val: number): void {
        if (this.writes >= WRITES_PER_TICK) return;
        this.writes++;
        this.sink.write(reg, val & 0xff);
    }

    /** Everything the parts do at one tick, then the tick's length is added to `frame`. */
    runTick(): void {
        this.writes = 0;
        if (!this.stalled && this.work > WORK_BASE + WORK_PER_TICK * this.ticks) this.cut();
        for (const p of this.parts) {
            if (!p.active) {
                this.release(p);
                continue;
            }
            p.opsThisTick = 0;
            this.tickPart(p);
        }
        // the song ended, or came back to its loop point, at the start of this tick
        if (this.endedFrame < 0 && this.ended) this.endedFrame = this.frame;
        if (this.firstLoopFrame < 0 && this.loops >= 1) this.firstLoopFrame = this.frame;
        this.ticks++;
        this.frame += this.period;
    }

    /** The song did more work than its length allows: every part is ended. */
    private cut(): void {
        this.stalled = true;
        for (const p of this.parts) this.stall(p);
    }

    private stall(p: Part): void {
        if (!p.active) return;
        p.stalled = true;
        this.stop(p, true);
    }

    /** Ends a part. Its key is let go; an SSG channel's envelope runs out its release unless the part is cut (`now`). */
    private stop(p: Part, now = false): void {
        if (p.held) this.keyOff(p);
        if (p.spec.kind === 'ssg' && (now || p.level4 === 0) && p.chipVolume !== 0) {
            p.chipVolume = 0;
            p.level4 = 0;
            this.write(0x08 + p.spec.channel, 0);
        }
        p.active = false;
        p.ticksLeft = 0;
    }

    /** The release of an SSG channel whose part has ended: the envelope goes on until the channel is silent. */
    private release(p: Part): void {
        if (p.spec.kind !== 'ssg' || p.stalled || p.level4 === 0) return;
        this.stepEnvelope(p);
    }

    // ── the part at a tick

    private tickPart(p: Part): void {
        if (p.ticksLeft > 0) {
            p.ticksLeft--;
            if (p.gateLeft > 0) {
                p.gateLeft--;
                if (p.gateLeft === 0) this.gateEnd(p);
            }
        }
        if (p.ticksLeft === 0) {
            if (p.reverbActive && p.reverbMode === 1) this.keyOff(p);
            p.fresh = false;
            this.fetch(p);
            if (p.active && !p.fresh) this.effects(p);
            else if (!p.active) this.release(p);
        } else {
            this.effects(p);
        }
    }

    private gateEnd(p: Part): void {
        if (p.noteSlur || !p.held) return;
        if (p.reverbOn && p.spec.kind !== 'rhythm' && p.spec.kind !== 'adpcm') {
            p.reverbActive = true;
            this.applyVolume(p);
        } else {
            this.keyOff(p);
        }
    }

    private count(p: Part): boolean {
        this.work++;
        if (++p.opsThisTick > PART_OPS_PER_TICK) {
            this.stall(p);
            return false;
        }
        return true;
    }

    /** Runs operations until one takes time, or the part ends. */
    private fetch(p: Part): void {
        const ops = p.prog.ops;
        for (;;) {
            if (!p.active) return;
            if (p.pc >= ops.length) {
                if (!this.wrap(p)) return;
                continue;
            }
            if (!this.count(p)) return;
            const i = p.pc++;
            const a = ops.a(i);
            const b = ops.b(i);
            switch (ops.code(i)) {
                case OP.NOTE:
                    p.timedSinceWrap = true;
                    this.playNote(p, a, b, ops.c(i), 0, false);
                    return;
                case OP.PORTA:
                    p.timedSinceWrap = true;
                    this.playNote(p, a, b, ops.c(i), ops.d(i), true);
                    return;
                case OP.REST:
                    p.timedSinceWrap = true;
                    // a slurred note followed by a rest ends with it
                    if (p.held && p.noteSlur) this.keyOff(p);
                    p.noteSlur = false;
                    p.ticksLeft = b;
                    p.gateLeft = 0;
                    p.porta = false;
                    return;
                case OP.END:
                    this.stop(p);
                    return;
                default:
                    this.control(p, i);
            }
        }
    }

    /** The part's ops ran out: back to its loop point, or the part ends. Returns whether there is more to run. */
    private wrap(p: Part): boolean {
        if (p.loopPc < 0 || !p.timedSinceWrap) {
            // no loop point, or a pass with no note and no rest in it: there is nothing more to play
            this.stop(p);
            return false;
        }
        p.wraps++;
        p.timedSinceWrap = false;
        p.sp = 0;
        p.pc = p.loopPc + 1;
        return true;
    }

    private control(p: Part, i: number): void {
        const ops = p.prog.ops;
        const a = ops.a(i);
        const b = ops.b(i);
        const kind = p.spec.kind;
        switch (ops.code(i)) {
            case OP.OCT_SET: p.oct = a; break;
            case OP.OCT_UP: p.oct = Math.min(10, p.oct + 1); break;
            case OP.OCT_DOWN: p.oct = Math.max(0, p.oct - 1); break;
            case OP.VOL:
                p.vol = a;
                this.applyVolume(p);
                break;
            case OP.VOL_REL:
                p.vol = clamp(p.vol + a, 0, 15);
                this.applyVolume(p);
                break;
            case OP.GATE: p.q = a; break;
            case OP.PAN:
                p.pan = a;
                if (kind === 'fm' && p.toneWritten) this.writeFmPan(p);
                break;
            case OP.DETUNE:
                p.detune = clamp(b === 1 ? p.detune + a : a, -32768, 32767);
                if (p.held) this.applyPitch(p);
                break;
            case OP.TRANSPOSE:
                p.transpose = clamp(b === 1 ? p.transpose + a : a, -256, 256);
                break;
            case OP.TEMPO: this.tb = a; break;
            case OP.TONE:
                if (kind === 'fm') {
                    p.toneNo = a;
                    p.tone = this.program.tones.get(a) ?? FALLBACK_TONE;
                    this.writeFmTone(p);
                }
                break;
            case OP.RHY_MASK: p.mask = a & 63; break;
            case OP.RHY_VOL:
                if (a === 0) p.rhyTotal = b;
                else p.rhyLevel[a - 1] = b;
                break;
            case OP.RHY_PAN: p.rhyPan[a] = b; break;
            case OP.LOOP_START:
                if (p.sp >= LOOP_STACK) {
                    this.stall(p);
                    break;
                }
                p.loopStart[p.sp] = i;
                p.loopLeft[p.sp] = b;
                p.sp++;
                break;
            case OP.LOOP_END:
                if (p.sp > 0) {
                    p.loopLeft[p.sp - 1]--;
                    if (p.loopLeft[p.sp - 1] > 0) p.pc = p.loopStart[p.sp - 1] + 1;
                    else p.sp--;
                }
                break;
            case OP.LOOP_ESC:
                if (p.sp > 0 && p.loopLeft[p.sp - 1] === 1) {
                    p.pc = a + 1;
                    p.sp--;
                }
                break;
            case OP.LOOP_POINT: p.loopPc = i; break;
            case OP.HWLFO:
                this.lfoReg = 8 | (a & 7);
                this.write(0x22, this.lfoReg);
                p.pms = b & 7;
                p.ams = ops.c(i) & 3;
                if (kind === 'fm') {
                    if (p.toneWritten) this.writeFmTone(p);
                    else this.writeFmPan(p);
                }
                break;
            case OP.LFO_SET:
                p.lfoDelay = a;
                p.lfoClock = Math.max(1, b);
                p.lfoAmp = ops.c(i);
                p.lfoSteps = ops.d(i);
                p.lfoOn = true;
                break;
            case OP.LFO_ON: p.lfoOn = a !== 0; break;
            case OP.LFO_DELAY: p.lfoDelay = a; break;
            case OP.LFO_CLOCK: p.lfoClock = Math.max(1, a); break;
            case OP.LFO_AMP: p.lfoAmp = a; break;
            case OP.LFO_STEPS: p.lfoSteps = a; break;
            case OP.LFO_OFF_PRESET: p.lfoOn = false; break;
            case OP.ENV:
                p.env = [a, b, ops.c(i), ops.d(i), ops.e(i), ops.f(i)];
                break;
            case OP.MIXER:
                p.mixer = a;
                if (kind === 'ssg') this.writeMixer(p);
                break;
            case OP.NOISE:
                this.write(0x06, a);
                break;
            case OP.REVERB: p.reverbAmount = a; break;
            case OP.REVERB_ON: p.reverbOn = a !== 0; break;
            case OP.REVERB_MODE: p.reverbMode = a; break;
            case OP.ECHO_SET:
                p.echoBack = Math.max(1, a);
                p.echoVolume = b;
                break;
            case OP.REGWRITE:
                this.write(a, b);
                break;
            default:
                break;
        }
    }

    // ── notes

    private playNote(p: Part, semitone: number, len: number, flags: number, dist: number, porta: boolean): void {
        const kind = p.spec.kind;
        const echo = (flags & FLAG_ECHO) !== 0;
        let key: number;
        if (echo) {
            const at = p.hist.length - p.echoBack;
            // with no note that far back the echo is o1c
            key = at >= 0 ? p.hist[at] : 12;
        } else {
            key = p.oct * 12 + semitone + p.transpose;
            p.hist.push(key);
            if (p.hist.length > 10) p.hist.shift();
        }
        const slurred = p.noteSlur && p.held;
        p.key = key;
        p.fresh = true;
        p.noteSlur = (flags & FLAG_SLUR) !== 0;
        p.ticksLeft = len;
        p.gateLeft = clamp(len - p.q, 1, len);
        p.porta = porta && len > 0;
        p.portaFrom = key;
        p.portaDist = dist;
        p.portaLen = len;
        p.portaAt = 0;
        p.semi = key;
        p.reverbActive = false;
        p.echoNow = echo;

        if (kind === 'adpcm') return;
        if (kind === 'rhythm') {
            this.playDrums(p);
            return;
        }
        if (!slurred) {
            if (p.held) this.keyOff(p);
            p.lfoT = 0;
            p.lfoValue = 0;
            p.lfoDir = 1;
            p.lfoN = 0;
            p.lfoLimit = p.lfoSteps > 0 ? p.lfoSteps : 0;
        }
        if (kind === 'fm') {
            if (!p.toneWritten) this.writeFmTone(p);
            else this.applyVolume(p);
        }
        this.applyPitch(p);
        if (!slurred) {
            if (kind === 'fm') this.write(0x28, 0xf0 | this.channelBits(p.spec.channel));
            else {
                p.envPhase = ENV_ATTACK;
                p.level4 = p.env[0] * 4;
                p.chipVolume = -1;
                this.writeMixer(p);
            }
            p.held = true;
        }
        if (kind === 'ssg') this.stepEnvelope(p);
    }

    private playDrums(p: Part): void {
        p.rhythmUsed = true;
        if (p.mask === 0) return;
        this.write(0x11, p.rhyTotal);
        for (let d = 0; d < 6; d++) {
            if ((p.mask >> d) & 1) this.write(0x18 + d, (this.panBits(p.rhyPan[d]) << 6) | p.rhyLevel[d]);
        }
        this.write(0x10, p.mask & 0x3f);
    }

    /** The chip's L/R bits (7 and 6) of a MML pan (0 none, 1 right, 2 left, 3 both), shifted down to bits 1 and 0. */
    private panBits(pan: number): number {
        return pan === 1 ? 1 : pan === 2 ? 2 : pan === 3 ? 3 : 0;
    }

    private keyOff(p: Part): void {
        p.held = false;
        p.reverbActive = false;
        if (p.spec.kind === 'fm') this.write(0x28, this.channelBits(p.spec.channel));
        else if (p.spec.kind === 'ssg') p.envPhase = ENV_RELEASE;
    }

    private channelBits(channel: number): number {
        return channel < 3 ? channel : channel + 1;
    }

    // ── what a tick does to a sounding part

    private effects(p: Part): void {
        const kind = p.spec.kind;
        if (kind === 'rhythm' || kind === 'adpcm') return;
        let pitch = false;
        if (p.porta && p.held) {
            // the last tick of the note is the one the second pitch is reached on
            p.portaAt++;
            const steps = Math.max(1, p.portaLen - 1);
            const at = Math.min(p.portaAt, steps);
            p.semi = p.portaFrom + (p.portaDist * at) / steps;
            pitch = true;
            if (at >= steps) p.porta = false;
        }
        if (p.held && p.lfoOn && this.stepLfo(p)) pitch = true;
        if (pitch) this.applyPitch(p);
        if (kind === 'ssg') this.stepEnvelope(p);
    }

    /** The software LFO. A triangle: up for `steps` updates, then down for twice that and up for twice that, around zero; negative steps: a ramp that goes on. Returns whether the value changed. */
    private stepLfo(p: Part): boolean {
        p.lfoT++;
        if (p.lfoT <= p.lfoDelay) return false;
        if ((p.lfoT - p.lfoDelay) % p.lfoClock !== 0) return false;
        if (p.lfoSteps < 0) {
            p.lfoValue = clamp(p.lfoValue + p.lfoAmp, -1048576, 1048576);
            return p.lfoAmp !== 0;
        }
        if (p.lfoSteps === 0) return false;
        p.lfoValue = clamp(p.lfoValue + p.lfoAmp * p.lfoDir, -1048576, 1048576);
        p.lfoN++;
        if (p.lfoN >= p.lfoLimit) {
            p.lfoDir = -p.lfoDir;
            p.lfoN = 0;
            p.lfoLimit = 2 * p.lfoSteps;
        }
        return p.lfoAmp !== 0;
    }

    private stepEnvelope(p: Part): void {
        const [, ar, dr, sl, sr, rr] = p.env;
        let level = p.level4;
        if (p.envPhase === ENV_ATTACK) {
            level = ar >= 255 ? 1020 : level + ar * ENV_QUARTERS;
            if (level >= 1020) {
                level = 1020;
                p.envPhase = ENV_DECAY;
            }
        }
        // an attack that reaches the top goes on into the decay in the same tick
        if (p.envPhase === ENV_DECAY) {
            const target = sl * 4;
            if (level > target) level = dr >= 255 ? target : Math.max(target, level - dr * ENV_QUARTERS);
            if (level <= target) p.envPhase = ENV_SUSTAIN;
        } else if (p.envPhase === ENV_SUSTAIN) {
            level = Math.max(0, level - sr * ENV_QUARTERS);
        } else if (p.envPhase === ENV_RELEASE) {
            level = rr >= 255 ? 0 : Math.max(0, level - rr * ENV_QUARTERS);
        }
        p.level4 = level;
        const chip = Math.round((this.effectiveVolume(p) * level) / 1020);
        if (chip !== p.chipVolume) {
            p.chipVolume = chip;
            this.write(0x08 + p.spec.channel, chip);
        }
    }

    // ── volume

    private effectiveVolume(p: Part): number {
        let v = p.vol;
        if (p.echoNow) v = Math.max(0, v - p.echoVolume);
        if (p.reverbActive) {
            // the reference's: FM int((v + R + 4) / 2) - 4, SSG int((v + R) / 2)
            v = p.spec.kind === 'fm' ? Math.trunc((v + p.reverbAmount + 4) / 2) - 4 : Math.trunc((v + p.reverbAmount) / 2);
        }
        return clamp(v, 0, 15);
    }

    private applyVolume(p: Part): void {
        if (p.spec.kind === 'fm') {
            if (p.toneWritten) this.writeFmVolume(p);
        } else if (p.spec.kind === 'ssg') {
            if (p.held || p.level4 > 0) this.stepEnvelopeVolumeOnly(p);
        }
    }

    private stepEnvelopeVolumeOnly(p: Part): void {
        const chip = Math.round((this.effectiveVolume(p) * p.level4) / 1020);
        if (chip !== p.chipVolume) {
            p.chipVolume = chip;
            this.write(0x08 + p.spec.channel, chip);
        }
    }

    // ── FM registers

    private fmReg(p: Part, base: number, offset = 0): number {
        const c = p.spec.channel;
        return c < 3 ? base + offset + c : 0x100 + base + offset + (c - 3);
    }

    private writeFmTone(p: Part): void {
        const tone = p.tone;
        const carriers = CARRIERS[tone.alg & 7];
        const volume = this.effectiveVolume(p);
        for (let o = 0; o < 4; o++) {
            const op = tone.ops[o];
            const slot = SLOT_OFFSET[o];
            this.write(this.fmReg(p, 0x30, slot), (op.dt << 4) | op.ml);
            this.write(this.fmReg(p, 0x40, slot), carriers.includes(o) ? this.carrierLevel(op.tl, volume) : op.tl);
            this.write(this.fmReg(p, 0x50, slot), (op.ks << 6) | op.ar);
            this.write(this.fmReg(p, 0x60, slot), ((p.ams > 0 ? 1 : op.am) << 7) | op.dr);
            this.write(this.fmReg(p, 0x70, slot), op.sr);
            this.write(this.fmReg(p, 0x80, slot), (op.sl << 4) | op.rr);
            this.write(this.fmReg(p, 0x90, slot), 0);
        }
        this.write(this.fmReg(p, 0xb0), (tone.fb << 3) | tone.alg);
        this.writeFmPan(p);
        p.toneWritten = true;
        p.writtenVolume = volume;
    }

    private writeFmPan(p: Part): void {
        this.write(this.fmReg(p, 0xb4), (this.panBits(p.pan) << 6) | (p.pms << 4) | p.ams);
    }

    private carrierLevel(tl: number, volume: number): number {
        const offset = volume === 0 ? 127 : (15 - volume) * FM_TL_PER_STEP;
        return Math.min(127, tl + offset);
    }

    private writeFmVolume(p: Part): void {
        const volume = this.effectiveVolume(p);
        if (volume === p.writtenVolume) return;
        p.writtenVolume = volume;
        const tone = p.tone;
        for (const o of CARRIERS[tone.alg & 7]) this.write(this.fmReg(p, 0x40, SLOT_OFFSET[o]), this.carrierLevel(tone.ops[o].tl, volume));
    }

    // ── pitch

    private applyPitch(p: Part): void {
        const semi = clamp(p.semi, 0, 95.99);
        const whole = Math.floor(semi);
        const frac = semi - whole;
        const note = whole % 12;
        const octave = Math.floor(whole / 12);
        if (p.spec.kind === 'fm') {
            const here = FNUM_OCTAVE_4[note];
            const next = note === 11 ? FNUM_OCTAVE_4[0] * 2 : FNUM_OCTAVE_4[note + 1];
            let fnum = Math.round(here + (next - here) * frac) + p.detune + Math.trunc(p.lfoValue);
            let block = octave;
            while (fnum > 2047 && block < 7) {
                fnum = (fnum + 1) >> 1;
                block++;
            }
            fnum = clamp(fnum, 1, 2047);
            const hi = (block << 3) | (fnum >> 8);
            const lo = fnum & 0xff;
            if (hi === p.lastHi && lo === p.lastLo) return;
            p.lastHi = hi;
            p.lastLo = lo;
            // the high byte first: the chip takes the frequency when the low byte is written
            this.write(this.fmReg(p, 0xa4), hi);
            this.write(this.fmReg(p, 0xa0), lo);
        } else {
            const period = (n: number, o: number): number => (SSG_PERIOD_OCTAVE_0[n] + (o > 0 ? 1 << (o - 1) : 0)) >> o;
            const here = period(note, octave);
            const next = note === 11 ? period(0, octave + 1) : period(note + 1, octave);
            const base = Math.round(here + (next - here) * frac);
            const value = clamp(base - p.detune - Math.round(p.lfoValue / SSG_LFO_DIVISOR), 1, 4095);
            if (value === p.chipPeriod) return;
            p.chipPeriod = value;
            const c = p.spec.channel;
            this.write(c * 2, value & 0xff);
            this.write(c * 2 + 1, value >> 8);
        }
    }

    private writeMixer(p: Part): void {
        const c = p.spec.channel;
        let reg = this.mixerReg;
        reg = (p.mixer & 1) !== 0 ? reg & ~(1 << c) : reg | (1 << c);
        reg = (p.mixer & 2) !== 0 ? reg & ~(8 << c) : reg | (8 << c);
        if (reg === this.mixerReg) return;
        this.mixerReg = reg;
        this.write(0x07, reg);
    }

    // ── what the page reads

    snapshotOf(index: number): PartSnapshot | null {
        const p = this.parts.find((part) => MUC_PARTS[index].letter === part.spec.letter);
        if (!p) return null;
        return {
            playing: p.active,
            key: p.held || p.spec.kind === 'rhythm' ? p.key : -1,
            tone: p.spec.kind === 'fm' ? p.toneNo : -1,
            volume: p.vol,
            gate: p.q,
            detune: p.detune,
            pan: p.pan,
            keyOn: p.held,
            ticksLeft: p.ticksLeft,
            lfo: p.lfoOn,
            reverb: p.reverbOn,
            stalled: p.stalled,
            env: p.env,
            mixer: p.mixer,
            chipVolume: Math.max(0, p.chipVolume),
            chipPeriod: p.chipPeriod,
            rhythmUsed: p.rhythmUsed,
        };
    }
}
