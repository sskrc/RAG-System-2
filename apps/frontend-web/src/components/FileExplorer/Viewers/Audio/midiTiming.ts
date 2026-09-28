/* Pure helpers behind MidiDAWPlayer: the tempo map, WebAudioFont preset
   naming and the playback clock the note scheduler runs on. Nothing here
   touches Tone.js or the DOM, so vitest (node) can pin the arithmetic down.
   Background: midi-player-timing-2026-09-20.md (research + plan) and
   midi-player-timing-remaining-2026-09-29.md (tempo, catch-up, SMPTE). */

/* ── Time division (MThd) ───────────────────────────────────────── */

/* The header's division word says what a tick is. With the top bit clear it
   is ticks per quarter note, and the Set Tempo events turn beats into
   seconds. With the top bit set it is SMPTE: `-fps` in the high byte and
   ticks per frame in the low one, so a tick is a fixed slice of real time and
   Set Tempo does not move anything. @tonejs/midi only reads the first form;
   for SMPTE its `ppq` stays undefined and every time it derives is NaN. */

export type TimeDivision =
    | { kind: 'ppq'; ppq: number }
    | { kind: 'smpte'; framesPerSecond: number; ticksPerFrame: number };

export function readTimeDivision(bytes: Uint8Array): TimeDivision | null {
    // "MThd", chunk length (4), format (2), track count (2), division (2)
    if (bytes.length < 14 || bytes[0] !== 0x4d || bytes[1] !== 0x54 || bytes[2] !== 0x68 || bytes[3] !== 0x64) {
        return null;
    }
    const division = (bytes[12] << 8) | bytes[13];
    if (division & 0x8000) {
        return { kind: 'smpte', framesPerSecond: 0x100 - (division >> 8), ticksPerFrame: division & 0xff };
    }
    return { kind: 'ppq', ppq: division };
}

/** Ticks per quarter note when neither the parser nor the header gives one. */
export const DEFAULT_PPQ = 480;

/** Nominal tempo an SMPTE file is laid on. Only the ratio to it matters (the
    BPM field shows it, and Set Tempo scales from it). */
export const SMPTE_NOMINAL_BPM = 120;

/**
 * The ppq and tempo events the player times the file with. A PPQ file keeps
 * its own; an SMPTE file becomes one fixed tempo whose ppq makes a tick last
 * exactly 1 / (fps × ticksPerFrame) seconds, which is what the file means.
 * `-29` is 30-drop-frame, i.e. 29.97 frames per second.
 */
export function timingBasis(
    division: TimeDivision | null,
    parserPpq: number | undefined,
    tempos: { ticks: number; bpm: number }[],
): { ppq: number; tempos: { ticks: number; bpm: number }[] } {
    if (division?.kind === 'smpte') {
        const fps = division.framesPerSecond === 29 ? 30000 / 1001 : division.framesPerSecond;
        const ticksPerSecond = fps * division.ticksPerFrame;
        if (Number.isFinite(ticksPerSecond) && ticksPerSecond > 0) {
            return {
                ppq: ticksPerSecond * 60 / SMPTE_NOMINAL_BPM,
                tempos: [{ ticks: 0, bpm: SMPTE_NOMINAL_BPM }],
            };
        }
    }
    const usable = (ppq: number | undefined): ppq is number => typeof ppq === 'number' && Number.isFinite(ppq) && ppq > 0;
    const headerPpq = division?.kind === 'ppq' ? division.ppq : undefined;
    const ppq = usable(parserPpq) ? parserPpq : usable(headerPpq) ? headerPpq : DEFAULT_PPQ;
    return { ppq, tempos };
}

/* ── Tempo map: tick ↔ seconds (O(log n) per call) ─────────────── */

export interface TempoEvent {
    ticks: number;
    bpm: number;
    /** Seconds elapsed from tick 0 up to this tempo event. */
    cumulativeSeconds: number;
}

export function buildTempoMap(tempos: { ticks: number; bpm: number }[], ppq: number): TempoEvent[] {
    const sorted = tempos
        .filter(event => Number.isFinite(event.ticks) && Number.isFinite(event.bpm) && event.bpm > 0)
        .sort((a, b) => a.ticks - b.ticks);
    if (sorted.length === 0) {
        return [{ ticks: 0, bpm: 120, cumulativeSeconds: 0 }];
    }
    if (!sorted.some(event => event.ticks === 0)) {
        sorted.unshift({ ticks: 0, bpm: 120 });
    }
    const map: TempoEvent[] = [];
    let cumSec = 0;
    for (let i = 0; i < sorted.length; i++) {
        if (i > 0) {
            const prevBpm = sorted[i - 1].bpm;
            const deltaTicks = sorted[i].ticks - sorted[i - 1].ticks;
            cumSec += (deltaTicks / ppq) * (60 / prevBpm);
        }
        map.push({ ticks: sorted[i].ticks, bpm: sorted[i].bpm, cumulativeSeconds: cumSec });
    }
    return map;
}

/** Index of the last tempo event at or before `ticks`. Several events on the
    same tick resolve to the last one, which is what a sequencer does too. */
function tempoIndexAtTick(ticks: number, tempoMap: TempoEvent[]): number {
    let low = 0;
    let high = tempoMap.length - 1;
    while (low < high) {
        const mid = (low + high + 1) >>> 1;
        if (tempoMap[mid].ticks <= ticks) low = mid;
        else high = mid - 1;
    }
    return low;
}

export function ticksToSeconds(ticks: number, tempoMap: TempoEvent[], ppq: number): number {
    const ev = tempoMap[tempoIndexAtTick(ticks, tempoMap)];
    const deltaTicks = ticks - ev.ticks;
    return ev.cumulativeSeconds + (deltaTicks / ppq) * (60 / ev.bpm);
}

export function secondsToTicks(seconds: number, tempoMap: TempoEvent[], ppq: number): number {
    let low = 0;
    let high = tempoMap.length - 1;
    while (low < high) {
        const mid = (low + high + 1) >>> 1;
        if (tempoMap[mid].cumulativeSeconds <= seconds) low = mid;
        else high = mid - 1;
    }
    const ev = tempoMap[low];
    const deltaSeconds = seconds - ev.cumulativeSeconds;
    return ev.ticks + deltaSeconds * ev.bpm * ppq / 60;
}

export function bpmAtTick(ticks: number, tempoMap: TempoEvent[]): number {
    return tempoMap[tempoIndexAtTick(ticks, tempoMap)].bpm;
}

/* ── WebAudioFont preset names ──────────────────────────────────── */

/* WebAudioFont ships one file per melodic program (`<program><variant>_<sf2>`,
   e.g. `0640_GeneralUserGS_sf2_file`) and one file per *percussion note*
   (`128<note>_<variant>_<sf2>`, e.g. `12836_0_SBLive_sf2`). There is no kit
   file; a drum track needs one preset per distinct note it plays. The
   melodic file defines `_tone_<name>`, the drum file `_drum_<key>`. */

const MELODIC_SOUNDFONT = 'GeneralUserGS_sf2_file';

/** Drum variant to prefer: the only one whose catalogue covers every GM
    percussion note (35–81). Falling back to another variant for a single
    note keeps that note audible at the cost of a slightly different kit. */
export const PREFERRED_DRUM_SUFFIX = '_0_SBLive_sf2';

export function melodicPresetName(program: number): string {
    const normalized = Math.max(0, Math.min(127, Math.round(program || 0)));
    return `${normalized.toString().padStart(3, '0')}0_${MELODIC_SOUNDFONT}`;
}

/**
 * Drum preset file name for one percussion note, chosen from the loader's
 * catalogue (`WebAudioFontPlayer.loader.drumKeys()`, entries like
 * `36_0_SBLive_sf2`). Null when the catalogue has nothing for that note; the
 * caller then falls back to the synth voice for it.
 */
export function drumPresetName(pitch: number, catalogKeys: readonly string[]): string | null {
    const note = Math.round(pitch);
    const preferred = `${note}${PREFERRED_DRUM_SUFFIX}`;
    if (catalogKeys.includes(preferred)) return `128${preferred}`;
    const prefix = `${note}_`;
    const first = catalogKeys.find(key => key.startsWith(prefix));
    return first ? `128${first}` : null;
}

/** Global the preset file assigns itself to once its script has run. */
export function presetVariableName(presetName: string): string {
    // Drum files start with `128` + a two-digit note (five digits before the
    // first underscore); melodic files have four (`0640_…`, at most `1270_…`).
    const digits = presetName.match(/^\d+/)?.[0] ?? '';
    return digits.length >= 5 ? `_drum_${presetName.slice(3)}` : `_tone_${presetName}`;
}

/* ── Note length handed to WebAudioFont ─────────────────────────── */

/** Drum samples are one-shots (no loop points), so a long duration just lets
    the sample ring out; MIDI drum notes are often a single tick long. */
export const PERCUSSION_MIN_SEC = 2;
export const MELODIC_MIN_SEC = 0.1;

export function wafNoteDuration(durationSec: number, isPercussion: boolean): number {
    return isPercussion ? Math.max(PERCUSSION_MIN_SEC, durationSec) : Math.max(MELODIC_MIN_SEC, durationSec);
}

/* ── Playback clock ─────────────────────────────────────────────── */

/* The player anchors song time to the AudioContext clock at one point:
   `positionSec` of the song sits at `startedAtCtx` on the context clock, and
   from there the song runs `rate` song seconds per context second (Set
   Tempo). Everything else (the playhead, every scheduled note, on every
   sound path) is derived from that anchor, so the paths cannot drift apart. */

export interface PlaybackAnchor {
    /** Song position (seconds) at the anchor. */
    positionSec: number;
    /** AudioContext time the song reaches `positionSec`. */
    startedAtCtx: number;
    /** Song seconds per context second; 1 plays the file's own tempo map. */
    rate: number;
}

/** When playback (re)starts, the anchor is placed this far ahead of the
    context clock. The first scheduler pass then still finds the notes at
    the start position in the future instead of already late. */
export const START_LATENCY_SEC = 0.05;

/** A note this far in the past (context seconds) is dropped rather than played late. */
export const LATE_TOLERANCE_SEC = 0.05;

/** Song position at `ctxNow`; holds at the anchor until the clock reaches it. */
export function songSecondsAt(anchor: PlaybackAnchor, ctxNow: number): number {
    return anchor.positionSec + Math.max(0, ctxNow - anchor.startedAtCtx) * anchor.rate;
}

/**
 * Context time to start a note at, or null when it is already too far in
 * the past to be worth playing. A note slightly in the past starts now.
 */
export function noteScheduleTime(
    anchor: PlaybackAnchor,
    startTimeSec: number,
    ctxNow: number,
    lateTolerance: number = LATE_TOLERANCE_SEC,
): number | null {
    const at = anchor.startedAtCtx + (startTimeSec - anchor.positionSec) / anchor.rate;
    if (at < ctxNow - lateTolerance) return null;
    return Math.max(ctxNow, at);
}

/** Context seconds a span of song seconds lasts at the anchor's rate (note lengths). */
export function contextSeconds(anchor: PlaybackAnchor, songSec: number): number {
    return songSec / anchor.rate;
}

/* ── Set Tempo ──────────────────────────────────────────────────── */

export const MIN_PLAYBACK_RATE = 0.25;
export const MAX_PLAYBACK_RATE = 4;

export function clampPlaybackRate(rate: number): number {
    if (!Number.isFinite(rate) || rate <= 0) return 1;
    return Math.min(MAX_PLAYBACK_RATE, Math.max(MIN_PLAYBACK_RATE, rate));
}

/** Rate that makes the file's tempo at this point sound at `targetBpm`. The
    same ratio then scales every later tempo change of the file. */
export function rateForBpm(targetBpm: number, fileBpm: number): number {
    return clampPlaybackRate(targetBpm / fileBpm);
}

/**
 * The anchor re-cut at `ctxNow` for a new rate. The song position at
 * `ctxNow` is the same under both, so the song does not jump; only its speed
 * from there on changes. Still inside the start hold nothing has played at
 * the old rate yet, so the anchor just takes the new one.
 */
export function retimeAnchor(anchor: PlaybackAnchor, rate: number, ctxNow: number): PlaybackAnchor {
    if (ctxNow <= anchor.startedAtCtx) return { ...anchor, rate };
    return { positionSec: songSecondsAt(anchor, ctxNow), startedAtCtx: ctxNow, rate };
}

/* ── Scheduler catch-up ─────────────────────────────────────────── */

/**
 * When the scheduler has fallen so far behind that the next notes would be
 * dropped as late (a throttled background timer, a long main-thread stall),
 * the anchor moves back to `scheduledUntilSec`, the last song position whose
 * notes were handed to a sound path. The song then resumes from there a
 * moment from now instead of skipping the gap in silence, and the playhead
 * keeps showing what was actually heard. Null while the scheduler keeps up.
 */
export function catchUpAnchor(
    anchor: PlaybackAnchor,
    scheduledUntilSec: number,
    ctxNow: number,
    lateTolerance: number = LATE_TOLERANCE_SEC,
): PlaybackAnchor | null {
    const behindSec = songSecondsAt(anchor, ctxNow) - scheduledUntilSec;
    if (behindSec <= lateTolerance * anchor.rate) return null;
    return { positionSec: scheduledUntilSec, startedAtCtx: ctxNow + START_LATENCY_SEC, rate: anchor.rate };
}
