/* What the screen knows of an engine, and nothing of its format.

   The viewer (FmMusicViewer.tsx) is drawn from these types. An engine gives its `FmEngineView`: which channels
   there are, how the state words of a block become a frame of those channels (a key, a level, a tone number),
   how mute and solo become the engine's mask, and how its own environment (the Worker) is made. The registry
   row of an engine (F2d) holds that view next to its extensions and its companions; a format the screen has not
   met needs a view and nothing in the screen changes (fm-music-viewer-2026-11-14.md 3.1, "形式を知らない"). */

import type { FmEnvironment, FmBlockState } from './fmPlayer';
import type { FmEngineMeta, FmMask, FmSongInfo } from './engine-protocol';
import type { FmSongText } from './fmSongText';

/** What a channel is, for its colour and where it is listed. */
export type FmChannelGroup = 'fm' | 'ssg' | 'rhythm' | 'adpcm' | 'ppz' | 'scc' | 'wave';

export interface FmChannelSpec {
    id: string;
    /** Short, as FMDSP writes it: FM1, SSG2, RHY. */
    label: string;
    group: FmChannelGroup;
    /**
     * What mute and solo are kept under. A chip channel that several parts share (FM3 and its three extra parts) has
     * one, so silencing any of them silences the channel, as the chip does.
     */
    muteId: string;
    /** Listed only after the song has used it (the extra FM3 parts, the PPZ8's eight). */
    optional: boolean;
    /** `KeyboardEvent.code` of the digit that mutes it (FMDSP's: 1 to 9, 0, -). Absent: no key. */
    muteCode?: string;
}

export interface FmDrumFrame {
    /** BD, SD, TOP, HH, TOM, RIM. */
    name: string;
    /** 0 to 1 on the meter's scale. */
    level: number;
    playing: boolean;
}

export interface FmChannelFrame {
    /** The part has not ended. */
    active: boolean;
    /** Semitones from C0, the key a keyboard lights; null: a rest, or nothing playing. */
    note: number | null;
    /** What FMDSP writes for the key: `o4C+`, `R` for a rest, `S` for a part that is not playing. */
    noteText: string;
    /** 0 to 1 on the meter's scale (FMDSP's: 48 dB). */
    level: number;
    tone: number | null;
    volume: number | null;
    gate: number | null;
    detune: number | null;
    /** The rhythm's six sounds; null for every other channel. */
    drums: FmDrumFrame[] | null;
}

export interface FmOperator {
    ar: number;
    dr: number;
    sr: number;
    rr: number;
    sl: number;
    tl: number;
    ks: number;
    ml: number;
    dt: number;
    am: number;
    /** OPM's second detune (0 to 3); the OPN chips have none. */
    dt2?: number;
}

/** A four-operator tone (OPN, OPNA, OPM): the operators in the order of the diagrams, OP1 to OP4. */
export interface FmFourOpTone {
    kind: 'fm4';
    /** The number the song gave it; null for a tone the chip has that no number names. */
    number: number | null;
    alg: number;
    fb: number;
    /** OPM's AMS and PMS of the channel (the hardware LFO's sensitivities); the OPN chips' tones are read without them. */
    ams?: number;
    pms?: number;
    ops: [FmOperator, FmOperator, FmOperator, FmOperator];
}

/** An SSG channel's sound: the driver's envelope and what the chip was told. */
export interface FmSsgTone {
    kind: 'ssg';
    /** The envelope is the newer form (AR DR SR RR SL) and not the older (AL DR SR RR). */
    newEnvelope: boolean;
    envelope: [number, number, number, number];
    sl: number;
    al: number;
    tone: boolean;
    noise: boolean;
    volume: number;
    period: number;
}

/** One operator of a two-operator tone (OPLL, OPL): the chip's own fields. `tl` is the total level (the OPLL's modulator only: its carrier has none). */
export interface FmTwoOperator {
    am: number;
    vib: number;
    eg: number;
    ksr: number;
    mult: number;
    ksl: number;
    tl: number;
    ar: number;
    dr: number;
    sl: number;
    rr: number;
    ws: number;
}

/** A two-operator tone (OPLL's YM2413, OPL's Y8950): the modulator and the carrier, rebuilt from the registers (the file has no tone table). */
export interface FmTwoOpTone {
    kind: 'op2';
    chip: 'opll' | 'opl';
    /** The OPLL's built-in instrument 1 to 15 (0: the custom one the song wrote into registers 0 to 7); null for the OPL (it has no instruments). */
    instrument: number | null;
    fb: number;
    /** The OPL's connection (0: the modulator feeds the carrier, 1: they are added); null for the OPLL (always fed). */
    connection: number | null;
    ops: [FmTwoOperator, FmTwoOperator];
}

export type FmToneRead = FmFourOpTone | FmSsgTone | FmTwoOpTone;

/** The block the song is in, as the screen draws it. */
export interface FmFrameView {
    /** By channel id. */
    channels: Readonly<Record<string, FmChannelFrame>>;
    /** What a channel sounds with now (FM: the chip's own tone; SSG: its envelope), by channel id. */
    tones: Readonly<Record<string, FmToneRead>>;
    tempo: number | null;
    loopCount: number;
    /** The rhythm part has been used (the note about the rhythm's sound is for a song that uses it). */
    rhythmUsed: boolean;
}

export interface FmEngineFeatures {
    mute: boolean;
    seek: boolean;
    loops: boolean;
    /** The engine takes a rhythm ROM (the screen says how the rhythm is sounded). */
    rhythmRom: boolean;
}

export interface FmEngineView {
    id: string;
    /** For the bar: PMD. */
    name: string;
    /** The sound chips the engine makes: YM2608. */
    chips: readonly string[];
    /**
     * Present on an engine that has no song, only the voices of a bank (a `.syx`): the screen is the voice viewer (FmVoiceViewer), not the channel stage,
     * and the family says which machine's voices they are. The rest of the view (channels, decode, ...) is empty.
     */
    voiceBank?: { family: 'dx7' | 'tx81z' };
    /**
     * Present on a view that has no engine and plays nothing, only a file of FM voices (`.opm` `.tfi` `.dmp` `.y12`): the screen is FmVoiceFileViewer, which reads the file itself.
     */
    voiceFile?: { format: 'opm' | 'tfi' | 'dmp' | 'y12' };
    /** The channels in the order they are listed. */
    channels: readonly FmChannelSpec[];
    features: FmEngineFeatures;
    createEnvironment(): FmEnvironment;
    /** The rhythm image the bundle ships, checked (rhythmRom.ts); null where it cannot be had. Only asked when `features.rhythmRom`. */
    shippedRhythmRom(): Promise<Uint8Array | null>;
    decode(block: FmBlockState, meta: FmEngineMeta): FmFrameView;
    /** The engine's mask for the muteIds that are silenced. */
    maskFor(silenced: ReadonlySet<string>): FmMask;
    /** The song's title, composer, arranger and memo, read from the engine's text lines (which line is which is the engine's). */
    songText(info: FmSongInfo): FmSongText;
    /** The tones the song file holds, in the file's order. */
    songTones(info: FmSongInfo): FmFourOpTone[];
    /** Which channels sound with tone `number` now. */
    channelsUsingTone(frame: FmFrameView, number: number): string[];
    /** The names the song's file gives its channels, by channel id, where they differ from song to song (GME's voices: `Square 1`, `Triangle`). Absent: the specs' labels. */
    channelLabels?(info: FmSongInfo): Readonly<Record<string, string>>;
}
