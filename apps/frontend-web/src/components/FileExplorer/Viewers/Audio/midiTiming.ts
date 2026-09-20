/* Pure helpers behind MidiDAWPlayer: the tempo map, WebAudioFont preset
   naming and the playback clock the note scheduler runs on. Nothing here
   touches Tone.js or the DOM, so vitest (node) can pin the arithmetic down.
   Background: midi-player-timing-2026-09-20.md (research + plan). */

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
   `positionSec` of the song sits at `startedAtCtx` on the context clock.
   Everything else (the playhead, every scheduled note, on every sound path)
   is derived from that anchor, so the paths cannot drift apart. */

export interface PlaybackAnchor {
    /** Song position (seconds) at the anchor. */
    positionSec: number;
    /** AudioContext time the song reaches `positionSec`. */
    startedAtCtx: number;
}

/** When playback (re)starts, the anchor is placed this far ahead of the
    context clock. The first scheduler pass then still finds the notes at
    the start position in the future instead of already late. */
export const START_LATENCY_SEC = 0.05;

/** A note this far in the past is dropped rather than played late. */
export const LATE_TOLERANCE_SEC = 0.05;

/** Song position at `ctxNow`; holds at the anchor until the clock reaches it. */
export function songSecondsAt(anchor: PlaybackAnchor, ctxNow: number): number {
    return anchor.positionSec + Math.max(0, ctxNow - anchor.startedAtCtx);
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
    const at = anchor.startedAtCtx + (startTimeSec - anchor.positionSec);
    if (at < ctxNow - lateTolerance) return null;
    return Math.max(ctxNow, at);
}
