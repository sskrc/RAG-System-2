/* What the page, the engine's Worker and the AudioWorklet say to each other
   (fm-music-viewer-2026-11-14.md 3.2 and 3.3; fm-music-viewer-f2b-2026-11-14.md
   has the reasons).

   Three parties, two channels:

     page ── postMessage ──▶ Worker ── MessageChannel ──▶ Worklet ── node.port ──▶ page
                             Worker ◀─ 'consumed' ──────  Worklet

   The Worker makes the PCM and the state a block at a time. The PCM goes to the
   Worklet directly (the page is not in the way of the sound); the state of the
   same block goes to the page, which draws from it. Every block carries the
   `epoch` it was made in and its place in the song (`startFrame`, in frames of
   the engine's own sample rate), so a consumer drops what a seek made stale and
   can tell a gap from a continuation. */

/** Frames of PCM in one block: the size of a `render` call (docs/fm-audio.md: 4096 to 8192). */
export const BLOCK_FRAMES = 4096;

/** The Worker makes blocks while the Worklet holds less than this much unplayed sound (seconds). */
export const AHEAD_SEC = 0.5;

/** A seek skips this much of the song in one call (the engine takes 5 s at most: docs/fm-audio.md). */
export const SKIP_STEP_SEC = 2;

/** `measure` is asked for at most this many ticks (an ordinary song is a few thousand; docs/fm-audio.md). */
export const MEASURE_MAX_TICKS = 50000;

/** A call the Worker makes may take this long (ms) before the page ends the Worker. Normally a call is a
    few ms (a block) to 70 ms (2 s of skip); the engine's own limits come first (docs/fm-audio.md). */
export const WATCHDOG_MS = 4000;

/** Loading the module (fetch and compile of the WASM) may take this long (ms) before the page ends the Worker. */
export const INIT_WATCHDOG_MS = 20000;

/** A song stops when its loop count reaches this, unless told otherwise. */
export const DEFAULT_LOOPS = 2;

/** The engine takes loop counts up to this (more is an ERR_ARG that would end the session). */
export const MAX_LOOPS = 255;

/** A seek goes no further than this many seconds, whatever is asked (a song of unknown length: 3 s of skip per 100 s of song). */
export const MAX_SEEK_SEC = 3600;

/** A loop count the engine takes: a whole number from 1 to MAX_LOOPS; what is not a number is the default. */
export function clampLoops(loops: number): number {
    if (Number.isNaN(loops)) return DEFAULT_LOOPS;
    return Math.min(MAX_LOOPS, Math.max(1, Math.floor(loops)));
}

/** A place to seek to, in seconds: finite and not before the start. Null for what is not a number (there is nowhere to go). */
export function clampSeekSec(sec: number, durationSec: number | null): number | null {
    if (Number.isNaN(sec)) return null;
    const end = durationSec === null ? MAX_SEEK_SEC : Math.min(MAX_SEEK_SEC, Math.max(0, durationSec - 0.1));
    return Math.min(end, Math.max(0, sec));
}

/** What the engine refused, or why a Worker is not trusted any more. */
export type FmErrorCode =
    | 'format' // not a song of this engine
    | 'size' // empty or too large
    | 'unsupported' // understood and not played
    | 'state' // a call out of order (the page's bug)
    | 'nomem'
    | 'arg'
    | 'stalled' // the song did more work than its sound is worth (the engine cut it), or the Worker hung
    | 'worker' // the Worker could not start or threw
    | 'audio' // the page could not make an audio output
    | 'internal';

/** One file a song names (PMD: slot 0 PPC, 1 and 2 PPZ banks; fm-music-viewer-f2a-2026-11-14.md). Slot 4 of PMD is not a file the song names:
 *  it is the voice file (.FF) a song with notes and no tone table leans on, and is only ever `unsupported` (fm-music-viewer-f2e2-2026-11-15.md). */
export interface FmFile {
    slot: number;
    bytes: Uint8Array;
}

/** A file a song names and what became of it. `nameBytes` is the engine's text (Shift_JIS), undecoded. */
export interface FmCompanion {
    slot: number;
    nameBytes: Uint8Array;
    /** 'needed': named and not given. */
    status: 'needed' | 'loaded' | 'broken' | 'unsupported';
}

/** What `measure` found, without making sound. */
export interface FmMeasure {
    /** 'loops': reached the loop count asked for. 'ended': the song ended first. 'budget': gave up (length unknown). */
    result: 'loops' | 'ended' | 'budget';
    frames: number;
    /** The frame the song first came back to its loop point, if it did. */
    loopFrame: number | null;
}

/** The chip cores an engine can play on (an engine with one core, MDX's Nuked-OPM, has nothing to choose and says nothing: `FmSongInfo.core` is absent). PMD: 'libopna' is 98fmplayer's own chip (no hardware LFO, SSG-EG or CSM; the bytes of the
 *  reference port), 'ymfm' makes the FM part, the ADPCM and the rhythm with ymfm. */
export type FmCore = 'libopna' | 'ymfm';

/** What a load may ask for (absent: leave what is set; the default is ymfm with libopna's SSG: "hybrid"). `ssg` 'ymfm' goes with chip 'ymfm' only. */
export interface FmCoreChoice {
    chip?: FmCore;
    ssg?: FmCore;
}

/** The cores a song plays on. */
export interface FmCoreInfo {
    chip: FmCore;
    ssg: FmCore;
}

export interface FmSongInfo {
    /** The song's text lines, undecoded (PMD: 0 title, 1 composer, 2 arranger, 3.. memo; null: none). */
    text: (Uint8Array | null)[];
    /** The tone table of the file, one record of words each (decodePmdTone). */
    tones: Uint32Array[];
    companions: FmCompanion[];
    /** The chip cores the song plays on. Absent for an engine that has one core only (MDX: Nuked-OPM; GME: its own cores): there is nothing to choose. */
    core?: FmCoreInfo;
    /** The song's tracks, for a file that holds several (NSF, HES, AY, SAP, GBS: GME); `current` counts from 0. Absent: a file of one song. */
    tracks?: { count: number; current: number };
}

export interface FmMask {
    /** Bits of the chip's channels to silence (PMD: LIBOPNA_CHAN_*; the PPZ8's 8 channels). */
    opna: number;
    ppz8: number;
}

/** What the engine says about itself once, when its module is up. */
export interface FmEngineMeta {
    id: string;
    /** Frames per second of the PCM the engine makes. The AudioContext is made at this rate (no resampling). */
    sampleRate: number;
    /** Where the fields of the state words are (decodePmdState). */
    stateLayout: Record<string, number>;
}

/** What a player is given for an engine that has no song, only voices and keys (a `.syx` file's: syxCore.ts). `note`s are MIDI notes. */
export type FmInput =
    | { kind: 'note-on'; note: number; velocity: number }
    | { kind: 'note-off'; note: number }
    | { kind: 'all-off' }
    /** Play the voice of the loaded bank with this index from now on (the keys that are held are let go). */
    | { kind: 'voice'; index: number };

// ── page → Worker

export type WorkerRequest =
    /** `wasmUrl`: the engine's WASM, where it is not next to the module under its own name (a URL with the file's digest in it). */
    | { type: 'init'; moduleUrl: string; wasmUrl?: string }
    /** The other end of the channel the PCM goes to the Worklet by; absent, nothing is sent (a silent run). */
    | { type: 'attach'; pcmPort: MessagePort | null }
    | {
          type: 'load';
          epoch: number;
          song: Uint8Array;
          files: FmFile[];
          /** Absent: leave what is set. null: no ROM. */
          rhythmRom?: Uint8Array | null;
          /** The chip cores (absent: leave what is set). */
          core?: FmCoreChoice;
          /** The track of a file that holds several, counting from 0 (absent: the first). A seek loads the same track again. */
          track?: number;
          loops: number;
      }
    /** Make the song's sound start from `sec` instead (a new epoch). */
    | { type: 'seek'; epoch: number; sec: number }
    /** A silent run has no Worklet to say how far the sound has played: the page does. */
    | { type: 'credit'; epoch: number; frame: number }
    | { type: 'mask'; mask: FmMask }
    /** A key or a voice, for an engine whose core takes them (`FmEngineCore.input`); the others ignore it. */
    | { type: 'input'; input: FmInput }
    | { type: 'loops'; loops: number }
    | { type: 'unload' };

// ── Worker → page

export type WorkerEvent =
    | { type: 'ready'; engine: FmEngineMeta }
    | { type: 'loaded'; epoch: number; info: FmSongInfo; measure: FmMeasure }
    | { type: 'load-failed'; epoch: number; code: FmErrorCode; message: string }
    /** The song is at the frame a seek asked for, and its blocks follow. `frame` while it is on the way. */
    | { type: 'progress'; epoch: number; frame: number }
    | { type: 'seeked'; epoch: number; frame: number }
    /** The state at the end of a block of PCM (`state` is the engine's state words). */
    | { type: 'block'; epoch: number; startFrame: number; frames: number; state: Uint32Array }
    /** No more blocks: the song reached its loop count at `frame`. */
    | { type: 'end'; epoch: number; frame: number }
    | { type: 'measured'; measure: FmMeasure }
    /** The Worker is making something (a call into the engine is under way, or about to be). */
    | { type: 'busy' }
    /** The Worker has nothing to make until it is told or credited. */
    | { type: 'idle' }
    | { type: 'error'; epoch: number; code: FmErrorCode; message: string };

// ── Worker → Worklet (the MessageChannel), and back

export type PcmMessage =
    /** `pcm` is `frames` frames of interleaved stereo int16. */
    | { type: 'pcm'; epoch: number; startFrame: number; frames: number; pcm: ArrayBuffer }
    /** The song has no more: the Worklet reports the moment it plays the last frame. */
    | { type: 'end'; epoch: number; startFrame: number };

export type ConsumedMessage = { type: 'consumed'; epoch: number; frame: number };

// ── page ↔ Worklet (node.port)

export type WorkletRequest =
    | { type: 'port'; port: MessagePort }
    | { type: 'play' }
    | { type: 'pause' }
    /** Throw away what is queued; from now on `epoch` is the one that counts. */
    | { type: 'flush'; epoch: number };

export type WorkletEvent =
    /** The Worklet started playing `songFrame` at `ctxTime` (context seconds): the page puts its anchor there. */
    | { type: 'anchor'; epoch: number; songFrame: number; ctxTime: number }
    /** The queue ran dry at `songFrame`: the sound stops there until the next 'anchor'. */
    | { type: 'starved'; epoch: number; songFrame: number; ctxTime: number }
    /** `songFrame` is null when the Worklet does not know where the song is (nothing of this epoch has been queued yet): the page keeps its own anchor. */
    | { type: 'paused'; epoch: number; songFrame: number | null; ctxTime: number }
    | { type: 'ended'; epoch: number; songFrame: number; ctxTime: number }
    | { type: 'stat'; epoch: number; songFrame: number | null; queuedFrames: number; underruns: number; gaps: number; played: number; peak: number };
