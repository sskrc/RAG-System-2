/* The KSS engine's state words, read as objects (the page's side).

   `fm98_kss_state` gives a flat array of 32-bit words (apps/fm-audio/kss/wrapper.c: the layout is written there and mirrored here;
   a test holds the two together). The header has the song's flags and the registers that are not a channel's; then CH_COUNT records of
   CH_STRIDE words, one for each channel of the five chips. The Worker sends the raw words of each block; the screen decodes the one it
   draws. */

export const KSS_HEADER = {
    version: 0, flags: 1, loopCount: 2, libkssLoops: 3, stop: 4, framesLo: 5, framesHi: 6, trackMin: 7, trackMax: 8, song: 9, type: 10,
    maskA: 11, maskB: 12, psgNoise: 13, psgEnvPeriod: 14, psgEnvShape: 15, opllRhythm: 16, sngNoise: 17, sngNoiseFreq: 18, sngNoiseVolume: 19,
    clock: 20, psgMixer: 21, infoCount: 22,
} as const;

export const KSS_HEADER_WORDS = 32;
export const KSS_CHANNEL_STRIDE = 12;

/** The bits of the flags word. */
export const KSS_FLAG = { loaded: 1, playing: 2, sega: 0x10, fmpac: 0x20, msxAudio: 0x40, sn76489: 0x80, kssx: 0x100, stereo: 0x200, mbkMissing: 0x400 } as const;

/** Where each chip's channels begin in the list of channels (wrapper.c CH_*). */
export const KSS_CH = { psg: 0, scc: 3, opll: 8, opllRhythm: 17, opl: 22, oplAdpcm: 31, sng: 32, count: 36 } as const;

/** The words of a channel's record. */
export const KSS_FIELD = { active: 0, period: 1, block: 2, volume: 3, tone: 4, level: 5, x0: 6, x1: 7, x2: 8 } as const;

export interface KssChannelWords {
    active: boolean;
    period: number;
    block: number;
    volume: number;
    tone: number;
    /** The loudest sample since the state was last read, in the chip's own unit. */
    level: number;
    x: [number, number, number];
}

export interface KssState {
    flags: number;
    playing: boolean;
    loopCount: number;
    stopped: boolean;
    frames: number;
    trackMin: number;
    trackMax: number;
    song: number;
    opllRhythmMode: boolean;
    channels: KssChannelWords[];
}

export function decodeKssState(words: Uint32Array, layout: Record<string, number>): KssState {
    const channels: KssChannelWords[] = [];
    const count = layout.trackCount ?? KSS_CH.count;
    for (let c = 0; c < count; c++) {
        const o = layout.trackOff + layout.trackStride * c;
        channels.push({
            active: words[o + KSS_FIELD.active] !== 0, period: words[o + KSS_FIELD.period], block: words[o + KSS_FIELD.block],
            volume: words[o + KSS_FIELD.volume], tone: words[o + KSS_FIELD.tone], level: words[o + KSS_FIELD.level],
            x: [words[o + KSS_FIELD.x0], words[o + KSS_FIELD.x1], words[o + KSS_FIELD.x2]],
        });
    }
    const flags = words[KSS_HEADER.flags];
    return {
        flags,
        playing: (flags & KSS_FLAG.playing) !== 0,
        loopCount: words[KSS_HEADER.loopCount],
        stopped: words[KSS_HEADER.stop] !== 0,
        frames: words[KSS_HEADER.framesLo] + words[KSS_HEADER.framesHi] * 2 ** 32,
        trackMin: words[KSS_HEADER.trackMin],
        trackMax: words[KSS_HEADER.trackMax],
        song: words[KSS_HEADER.song],
        opllRhythmMode: (words[KSS_HEADER.opllRhythm] & 0x20) !== 0,
        channels,
    };
}

/** The bytes of a word pair, little endian (the wrapper packs a tone's bytes four to a word). */
export function bytesOfWords(words: readonly number[], count: number): number[] {
    const out: number[] = [];
    for (let i = 0; i < count; i++) out.push((words[i >> 2] >>> (8 * (i & 3))) & 0xff);
    return out;
}
