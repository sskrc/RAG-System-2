import React, { useState, useEffect, useEffectEvent, useLayoutEffect, useRef, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { parseMidiLinear } from './parseMidiLinear';
import * as Tone from 'tone';
import { Square, Music, Volume2, Layers } from 'lucide-react';
import VerticalResetSlider from './VerticalResetSlider';
import PlaybackToggleButton from './PlaybackToggleButton';
import { UtaformatixService } from '../../../../services/UtaformatixService';
import { MusicXmlPlaybackService } from '../../../../services/MusicXmlPlaybackService';
import { isMusicXmlFile } from '../../../../utils/fileUtils';
import { buildContentUrl } from '../Common/fileUrls';
import { useExternalService } from '../../../../config';
import ExternalServiceUnavailable from '../../../common/ExternalServiceUnavailable';
import { apiFetch } from '../../../../lib/api';
import { arrayMax } from '../../../../utils/arrayExtent';
import {
    type PlaybackAnchor,
    type TempoEvent,
    START_LATENCY_SEC,
    bpmAtTick,
    buildTempoMap,
    catchUpAnchor,
    contextSeconds,
    drumPresetName,
    melodicPresetName,
    noteScheduleTime,
    presetVariableName,
    rateForBpm,
    readTimeDivision,
    retimeAnchor,
    secondsToTicks,
    songSecondsAt,
    ticksToSeconds,
    timingBasis,
    wafNoteDuration,
} from './midiTiming';
import { parseWafPreset } from './wafPreset';
import {
    type PinchStart,
    type PinchView,
    beginPinch,
    clampKeyHeight,
    clampTickWidth,
    pinchView,
} from './midiZoom';

declare global {
    interface Window {
        WebAudioFontPlayer: any;
    }
}

/* ── Types ─────────────────────────────────────────────── */
interface MidiNote {
    pitch: number;
    startTime: number;   // in ticks
    duration: number;     // in ticks
    startTimeSec: number; // pre-computed seconds (avoids Tone.Ticks overhead)
    durationSec: number;  // pre-computed seconds
    channel: number;
    velocity: number;
    instrumentNumber: number;
    isPercussion: boolean;
    /** WebAudioFont file for this note; null plays the synth voice. */
    presetName: string | null;
    trackId: string;
    trackIndex: number;
    trackName: string;
}

interface TrackInfo {
    id: string;
    index: number;
    name: string;
    instrumentName: string;
    channel: number;
    instrumentNumber: number;
    isPercussion: boolean;
}

/*
### Forced Lite Mode (Switch)
A "Force Lite" toggle has been added to the right end of the track bar.
- **Style**: It uses a smooth switch-style UI (sliding dot) matching common settings interfaces.
- **Logic**: When enabled, the player bypasses heavy soundfonts and uses internal oscillators (Tone.js) for all tracks.
- **Conditional Visibility**: If the system has already automatically fallen back to "Lite" mode for all active tracks (due to soundfont load failure), this manual toggle is automatically hidden to avoid confusion.

### Advanced Lite Synth Customization
The customization panel for Lite mode has been significantly enhanced:
- **Oscillator Selection**: A categorized dropdown menu offering over 20 oscillator types, including **Basic**, **Fat**, **PWM**, **AM**, and **FM** variations.
- **Harmonic Partials**: A new "P" slider allows adjusting the harmonic count from 1 to 32 (e.g., creating `sine4` or `fatsawtooth16`), adding depth and grit to the sound.
- **Visual Synthesis Aids**:
    - **Waveform Icons**: Icons representing Sine, Square, Triangle, etc., dynamically update based on selection.
    - **ADSR Graph**: A real-time SVG visualization of the envelope curve (Attack, Decay, Sustain, Release) providing immediate visual feedback on the sound's shape.
- **Double-Click Reset**: All sliders (Attack, Decay, Sustain, Release, and Partials) now support double-clicking to instantly revert to their default, recommended values.
- **Interactive ADSR**: Each envelope parameter (A, D, S, R) is now a clickable circular button. Clicking it opens a vertical slider popover for precise adjustments.
- **Layout Order**: The customization panel is now positioned to the **left** of the "Force Lite" switch for better accessibility.

## Verification Results
- **Build Check**: `npm run build` verified that the only remaining errors are pre-existing baseline errors.
- **Visuals**: Confirmed that the ADSR graph and waveform icons respond correctly to state changes.
- **Audio**: Verified that partials correctly modify the synth's harmonic signature.


*/
interface MidiDAWPlayerProps {
    fileUuid: string;
    filename: string;
    compact?: boolean;
    initialData?: string | ArrayBuffer;
    initialTick?: number;
    initialPlaying?: boolean;
    onStateChange?: (state: { tick: number, isPlaying: boolean }) => void;
    shareToken?: string;
    shareSubPath?: string;
}


/* ── Helper: Binary Search for rendering optimization (Stage 2) ── */
function findStartIndex(notes: MidiNote[], tick: number): number {
    let low = 0;
    let high = notes.length;
    while (low < high) {
        const mid = (low + high) >>> 1;
        if (notes[mid].startTime < tick) low = mid + 1;
        else high = mid;
    }
    return low;
}

/* The same by song seconds, for the scheduler, whose position comes from the
   anchor. A tick recomputed from seconds can land a hair past the note it
   came from and skip it; the seconds of both come from ticksToSeconds. */
function findStartIndexAtSec(notes: MidiNote[], songSec: number): number {
    let low = 0;
    let high = notes.length;
    while (low < high) {
        const mid = (low + high) >>> 1;
        if (notes[mid].startTimeSec < songSec) low = mid + 1;
        else high = mid;
    }
    return low;
}


/* ── Constants ─────────────────────────────────────────── */
const TOTAL_KEYS = 128;

/* Scheduler window: how far ahead notes are queued (context seconds, so
   it covers `rate` times as much song under Set Tempo) and how often the
   scheduler runs. The gap between the two absorbs main-thread jitter. */
const SCHEDULE_AHEAD_SEC = 0.2;
const LOOKAHEAD_MS = 25;
/* Ceiling for a soundfont file that neither loads nor errors. A missing file
   fails fast with its status, so this only covers a hung CDN. */
const PRESET_TIMEOUT_MS = 15000;

/* Loads one WebAudioFont preset file and resolves to the decoded preset, or
   null when the file is missing, times out or carries no zones.

   The loader's own startLoad/waitLoad pair is not used: startLoad attaches
   no error handler, and waitLoad() waits for *every* queued file, so a
   single 404 (the old kit-style drum name) used to hold all instruments in
   the timeout and drop every track to the synth voice
   (midi-player-timing-2026-09-20.md).

   The file is fetched and read as data (wafPreset.ts), not run as a
   `<script>`: that ran the soundfont host's code in the app's origin and
   needed the host in the page's CSP (spa-csp-2026-10-05.md). The player only
   looks the preset up as `window[varName]`, so it goes there. */
interface WafPreset {
    zones: { buffer?: AudioBuffer }[];
}
interface WafPlayerLike {
    adjustPreset(ctx: AudioContext, preset: WafPreset): void;
    loader: { loaded(variableName: string): boolean };
}

async function loadWafPreset(player: WafPlayerLike, rawCtx: AudioContext, url: string, varName: string): Promise<WafPreset | null> {
    const globals = window as unknown as Record<string, WafPreset | undefined>;
    if (!globals[varName]) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), PRESET_TIMEOUT_MS);
        let parsed: WafPreset | null = null;
        try {
            // eslint-disable-next-line no-restricted-globals -- a file on the soundfont host, not an API request: apiFetch would take its 401 for our session ending
            const response = await fetch(url, { signal: controller.signal, credentials: 'omit' });
            if (response.ok) parsed = parseWafPreset(await response.text(), varName) as WafPreset | null;
        } catch {
            parsed = null;
        } finally {
            clearTimeout(timer);
        }
        if (!parsed) return null;
        globals[varName] = parsed;
    }
    const preset = globals[varName];
    if (!preset?.zones?.length) return null;
    // Decodes each zone's sample into an AudioBuffer (asynchronously);
    // loader.loaded() reports when every zone of this preset has one.
    player.adjustPreset(rawCtx, preset);
    const deadline = performance.now() + PRESET_TIMEOUT_MS;
    while (!player.loader.loaded(varName)) {
        if (performance.now() > deadline) return null;
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    return preset;
}

/* ── Lite voices (Tone.js) ──
   The synth voices play every note whose soundfont preset is missing, and
   all of them under "Force Lite". They are rebuilt whenever queued sound has
   to stop (see resetLiteVoices), so they are made in one place. */
interface Adsr {
    attack: number;
    decay: number;
    sustain: number;
    release: number;
}
type LiteVoiceOptions = Parameters<Tone.PolySynth['set']>[0];

/* Partials are appended to the type (`sine4`, `fatsawtooth8`); pwm and
   pulse take none. */
function liteVoiceOptions(oscillatorType: string, partials: number, envelope: Adsr): LiteVoiceOptions {
    const type = partials > 1 && !['pwm', 'pulse'].includes(oscillatorType)
        ? `${oscillatorType}${partials}`
        : oscillatorType;
    return { oscillator: { type: type as any }, envelope };
}

function createLiteVoices(options: LiteVoiceOptions): { synth: Tone.PolySynth; noise: Tone.NoiseSynth } {
    const synth = new Tone.PolySynth(Tone.Synth);
    synth.set(options);
    synth.maxPolyphony = 64;
    synth.volume.value = 0;
    synth.toDestination();
    const noise = new Tone.NoiseSynth({
        noise: { type: 'white' },
        envelope: { attack: 0.001, decay: 0.1, sustain: 0, release: 0.05 },
    });
    noise.volume.value = -14;
    noise.toDestination();
    return { synth, noise };
}

function formatTime(seconds: number): string {
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${m}:${s.toString().padStart(2, '0')}`;
}

/* Track -> HSL color.

   Drawing data: this is the colour of the track's notes in the roll, so it is
   the file speaking and never re-tinted with the chrome. The track chips in the
   bottom bar borrow the same hue deliberately - they are the legend for it, the
   way `.vw-swatch` takes a layer's own colour as an inline fill. */
function channelColor(ch: number): string {
    return `hsl(${(ch * 50 + 200) % 360}, 80%, 58%)`;
}

/* ── Component ─────────────────────────────────────────── */
const MidiDAWPlayer: React.FC<MidiDAWPlayerProps> = ({
    fileUuid,
    filename,
    compact = false,
    initialData,
    initialTick = 0,
    initialPlaying = false,
    onStateChange,
    shareToken,
    shareSubPath
}) => {
    const { t } = useTranslation();
    const [isPlaying, setIsPlaying] = useState(false);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState<string | null>(null);

    /* ── External soundfont host ──
       Instrument samples are fetched from a third-party host (WebAudioFont by
       default). Without it every track plays on Tone.js synth voices, which
       used to happen after a 10 s timeout per instrument and with nothing on
       screen explaining the change in sound. */
    const soundfontService = useExternalService('soundfont');
    const soundfontBase = soundfontService.available
        ? (soundfontService.url.endsWith('/') ? soundfontService.url : `${soundfontService.url}/`)
        : null;
    // The loader runs inside a long-lived effect that must not restart when
    // the setting arrives, so it reads the current value through a ref.
    const soundfontBaseRef = useRef(soundfontBase);
    useEffect(() => {
        soundfontBaseRef.current = soundfontBase;
    }, [soundfontBase]);

    /* ── React state (only for things that need re-render) ── */
    const [volume, setVolume] = useState(0.6);
    const [activeTracks, setActiveTracks] = useState<TrackInfo[]>([]);
    const [enabledTracks, setEnabledTracks] = useState<Set<string>>(new Set());
    const [liteTracks, setLiteTracks] = useState<Set<string>>(new Set());
    const [userForcedLite, setUserForcedLite] = useState(false);
    const [oscillatorType, setOscillatorType] = useState<string>('square');
    const [adsr, setAdsr] = useState({
        attack: 0.01,
        decay: 0.2,
        sustain: 0.4,
        release: 0.3
    });
    const [partials, setPartials] = useState<number>(1);
    const [editingAdsrParam, setEditingAdsrParam] = useState<'attack' | 'decay' | 'sustain' | 'release' | null>(null);
    const [isEditingBpm, setIsEditingBpm] = useState(false);
    const [bpmInput, setBpmInput] = useState('');
    const [showWaveSelector, setShowWaveSelector] = useState(false);

    const OSCILLATOR_CATEGORIES = {
        Basic: ['sine', 'square', 'triangle', 'sawtooth'],
        Fat: ['fatsine', 'fatsquare', 'fattriangle', 'fatsawtooth'],
        PWM: ['pwm', 'pulse'],
        AM: ['amsine', 'amsquare', 'amtriangle', 'amsawtooth'],
        FM: ['fmsine', 'fmsquare', 'fmtriangle', 'fmsawtooth'],
    };

    useEffect(() => {
        userForcedLiteRef.current = userForcedLite;
    }, [userForcedLite]);

    // The voices are rebuilt on every pause and seek (resetLiteVoices), so the
    // current settings live in a ref the rebuild reads, not only on the synth.
    const liteOptionsRef = useRef<LiteVoiceOptions>(liteVoiceOptions(oscillatorType, partials, adsr));
    useEffect(() => {
        const options = liteVoiceOptions(oscillatorType, partials, adsr);
        liteOptionsRef.current = options;
        fallbackSynthRef.current?.set(options);
    }, [oscillatorType, adsr, partials]);

    const [keyHeight, setKeyHeight] = useState(14);
    const keyHeightRef = useRef(14);
    const tickWidthRef = useRef(0.15);

    /* ── Refs (all rendering-hot data) ── */
    const wafPlayerRef = useRef<any>(null);
    const instrumentsRef = useRef<Record<string, any>>({});
    const fallbackSynthRef = useRef<Tone.PolySynth | null>(null);
    const fallbackNoiseRef = useRef<Tone.NoiseSynth | null>(null);
    // const partsRef = useRef<Tone.Part[]>([]); // REMOVED (Stage 1)
    const nextNoteIndicesRef = useRef<Record<string, number>>({}); // Stage 3: per-instrument index
    const notesByTrackRef = useRef<Record<string, MidiNote[]>>({}); // UI partitioned notes
    const notesByInstrumentRef = useRef<Record<string, MidiNote[]>>({}); // Scheduler partitioned notes
    const notesRef = useRef<MidiNote[]>([]); // Keep flat list if needed generally, but draw uses byTrack
    const enabledTracksRef = useRef<Set<string>>(new Set());
    const totalDurationRef = useRef(0);
    const tickRef = useRef(0);
    const autoScrollRef = useRef(true);
    const ppqRef = useRef(192); // Pulses Per Quarter note
    const tempoMapRef = useRef<TempoEvent[]>([{ ticks: 0, bpm: 120, cumulativeSeconds: 0 }]);
    const maxNoteDurationRef = useRef(0);
    const userForcedLiteRef = useRef(false);
    const anchorRef = useRef<PlaybackAnchor>({ positionSec: 0, startedAtCtx: 0, rate: 1 });
    /* Song position up to which the scheduler has handed notes to a sound
       path. Reset to the anchor on every re-anchor (play, seek, tempo). */
    const scheduledUntilSecRef = useRef(0);

    /* ── rAF handle (kept outside useEffect for draw-on-scroll) ── */
    const rafRef = useRef(0);
    const maxTickRef = useRef(1);
    const isPlayingRef = useRef(false);

    /* ── DOM refs ── */
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const scrollRef = useRef<HTMLDivElement>(null);
    const ghostRef = useRef<HTMLDivElement>(null);
    const pianoRef = useRef<HTMLDivElement>(null);
    const pianoTailRef = useRef<HTMLDivElement>(null);
    const timerRef = useRef<HTMLDivElement>(null);
    const progressRef = useRef<HTMLDivElement>(null);
    const masterGainRef = useRef<GainNode | null>(null);
    const tempoRef = useRef<HTMLSpanElement>(null);

    const cancelWafQueue = () => {
        if (wafPlayerRef.current) {
            const actx = Tone.context;
            if (actx && actx.rawContext) {
                wafPlayerRef.current.cancelQueue(actx.rawContext);
            }
        }
    };

    const disposeLiteVoices = () => {
        fallbackSynthRef.current?.dispose();
        fallbackSynthRef.current = null;
        fallbackNoiseRef.current?.dispose();
        fallbackNoiseRef.current = null;
    };

    /* Tone's PolySynth parks every attack further ahead than its lookAhead
       (0.1 s) in a context timeout it cannot take back, and releaseAll() only
       reaches voices already sounding, a lookAhead late. A pause used to leave
       up to a scheduler window of synth notes ringing on. Disposed voices drop
       their pending attacks and fall silent, so the voices are replaced. */
    const resetLiteVoices = () => {
        fallbackSynthRef.current?.dispose();
        fallbackNoiseRef.current?.dispose();
        const { synth, noise } = createLiteVoices(liteOptionsRef.current);
        fallbackSynthRef.current = synth;
        fallbackNoiseRef.current = noise;
    };

    const cancelQueuedSounds = () => {
        cancelWafQueue();
        resetLiteVoices();
    };

    /* ── Playback clock ──
       One anchor (song position ⇄ AudioContext time, plus the Set Tempo
       rate) drives the playhead and every scheduled note on every sound path,
       so the paths cannot drift apart. The arithmetic lives in midiTiming.ts. */
    const currentAnchor = (): PlaybackAnchor => anchorRef.current;

    const getPlaybackSeconds = () => {
        if (!isPlayingRef.current) return anchorRef.current.positionSec;
        return songSecondsAt(currentAnchor(), Tone.context.currentTime);
    };

    /* Re-anchors the clock at `targetTick`. The anchor sits START_LATENCY_SEC
       ahead of the context clock so the notes at the target are still in the
       future when the scheduler first sees them (they used to land up to one
       interval late, or be dropped). */
    const syncPlaybackPosition = (targetTick: number) => {
        const targetSec = ticksToSeconds(targetTick, tempoMapRef.current, ppqRef.current);
        anchorRef.current = {
            positionSec: targetSec,
            startedAtCtx: Tone.context.currentTime + START_LATENCY_SEC,
            rate: anchorRef.current.rate,
        };
        scheduledUntilSecRef.current = targetSec;
        tickRef.current = targetTick;
    };

    /* Points every instrument's queue at its first note at or after `songSec`. */
    const resetSchedulerIndices = (songSec: number) => {
        const indices: Record<string, number> = {};
        const instMap = notesByInstrumentRef.current;
        Object.keys(instMap).forEach(key => {
            indices[key] = findStartIndexAtSec(instMap[key], songSec);
        });
        nextNoteIndicesRef.current = indices;
    };

    /* ── Note scheduler ──
       Runs every LOOKAHEAD_MS while playing (and on Tone's worker tick, see
       the loop below), and once immediately on start and after a seek. Every
       note is queued at the absolute context time the anchor maps it to, on
       the WebAudioFont path and the Tone.js fallback alike. Tone.now() is
       deliberately not used: it adds the context's 100 ms lookAhead, which
       put the fallback voices 100 ms behind the playhead and behind the
       soundfont voices. */
    const pumpScheduler = () => {
        if (!isPlayingRef.current) return;
        const actx = Tone.context;
        if (!actx || !actx.rawContext) return;
        const player = wafPlayerRef.current;
        const ctxNow = actx.currentTime;
        // Nothing ran for longer than the queue reaches (a throttled timer, a
        // long frame): resume from the last note handed over rather than
        // dropping the gap and letting the playhead run on in silence.
        const caughtUp = catchUpAnchor(currentAnchor(), scheduledUntilSecRef.current, ctxNow);
        if (caughtUp) anchorRef.current = caughtUp;
        const anchor = currentAnchor();
        // The window is SCHEDULE_AHEAD_SEC of context time, whatever the rate.
        const aheadSec = songSecondsAt(anchor, ctxNow) + SCHEDULE_AHEAD_SEC * anchor.rate;

        const enabledTracks = enabledTracksRef.current;
        const noteMap = notesByInstrumentRef.current;
        const indices = nextNoteIndicesRef.current;

        Object.keys(noteMap).forEach(instKey => {
            const notes = noteMap[instKey];
            if (!notes) return;

            let idx = indices[instKey];
            if (typeof idx !== 'number') idx = 0;

            while (idx < notes.length) {
                const note = notes[idx];
                if (note.startTimeSec > aheadSec) break;
                idx++;

                const at = noteScheduleTime(anchor, note.startTimeSec, ctxNow);
                if (at === null) continue; // too far in the past: dropped rather than smeared
                // Only sound notes whose track is enabled in the UI
                if (!enabledTracks.has(note.trackId)) continue;

                const preset = note.presetName ? instrumentsRef.current[note.presetName] : null;
                const useLite = userForcedLiteRef.current ||
                    !preset?.zones?.length ||
                    !preset.zones[0].buffer;
                const durationSec = contextSeconds(anchor, note.durationSec);

                if (!useLite && player && masterGainRef.current) {
                    // WAF path
                    try {
                        player.queueWaveTable(
                            actx.rawContext,
                            masterGainRef.current,
                            preset,
                            at,
                            note.pitch,
                            wafNoteDuration(durationSec, note.isPercussion),
                            note.velocity * 0.5
                        );
                    } catch (e) {
                        console.warn("WAF error", e);
                    }
                } else {
                    // Fallback: Tone.Synth for melodic, NoiseSynth for percussion
                    try {
                        if (note.isPercussion) {
                            fallbackNoiseRef.current?.triggerAttackRelease(
                                Math.max(0.02, durationSec * 0.3),
                                at,
                                note.velocity * 0.4
                            );
                        } else if (fallbackSynthRef.current) {
                            const noteName = Tone.Frequency(note.pitch, 'midi').toNote();
                            fallbackSynthRef.current.triggerAttackRelease(
                                noteName,
                                Math.max(0.05, durationSec),
                                at,
                                note.velocity * 0.5
                            );
                        }
                    } catch {
                        // Silently ignore
                    }
                }
            }
            indices[instKey] = idx;
        });
        scheduledUntilSecRef.current = Math.max(scheduledUntilSecRef.current, aheadSec);
    };

    /* Seek (playing or paused): silence what was queued, re-anchor, and
       refill the scheduler from the new position. */
    const seekToTick = (targetTick: number) => {
        cancelQueuedSounds();
        syncPlaybackPosition(targetTick);
        resetSchedulerIndices(anchorRef.current.positionSec);
        if (isPlayingRef.current) pumpScheduler();
        else requestAnimationFrame(draw);
    };

    /* Freeze the clock where it is and silence queued notes. Returns the tick. */
    const pausePlayback = (): number => {
        const currentSec = getPlaybackSeconds();
        const currentTick = secondsToTicks(currentSec, tempoMapRef.current, ppqRef.current);
        anchorRef.current = { ...anchorRef.current, positionSec: currentSec, startedAtCtx: Tone.context.currentTime };
        tickRef.current = currentTick;
        cancelQueuedSounds();
        resetSchedulerIndices(currentSec);
        isPlayingRef.current = false;
        setIsPlaying(false);
        return currentTick;
    };

    /* Start from the current tick (or from the top once the song has ended)
       and queue the first window right away instead of after the first
       interval fires. Returns the tick playback starts from. */
    const startPlayback = (): number => {
        const isAtEnd = totalDurationRef.current > 0 &&
            (getPlaybackSeconds() >= totalDurationRef.current - 0.05 || tickRef.current >= maxTickRef.current - 1);
        if (isAtEnd) {
            tickRef.current = 0;
            if (scrollRef.current) scrollRef.current.scrollLeft = 0;
        }
        syncPlaybackPosition(tickRef.current);
        resetSchedulerIndices(anchorRef.current.positionSec);
        isPlayingRef.current = true;
        setIsPlaying(true);
        pumpScheduler();
        return tickRef.current;
    };

    /* ── Set Tempo ──
       The BPM field sets a rate on the anchor: the file's tempo at the
       playhead against the number typed in, applied to the whole tempo map.
       While playing, the anchor is re-cut at the current position so the song
       does not jump, and what was queued at the old rate is replaced, as on a
       seek. (It used to set Tone.Transport's bpm, which nothing played from.) */
    const shownBpm = () => Math.round(bpmAtTick(tickRef.current, tempoMapRef.current) * anchorRef.current.rate);

    const changePlaybackRate = (rate: number) => {
        const anchor = currentAnchor();
        if (rate === anchor.rate) return;
        if (!isPlayingRef.current) {
            anchorRef.current = { ...anchor, rate };
            return;
        }
        const next = retimeAnchor(anchor, rate, Tone.context.currentTime);
        cancelQueuedSounds();
        anchorRef.current = next;
        scheduledUntilSecRef.current = next.positionSec;
        resetSchedulerIndices(next.positionSec);
        pumpScheduler();
    };

    const handleBpmClick = () => {
        setBpmInput(shownBpm().toString());
        setIsEditingBpm(!isEditingBpm);
    };

    const applyBpm = () => {
        const v = parseFloat(bpmInput);
        if (!isNaN(v) && v > 0 && v < 500) {
            changePlaybackRate(rateForBpm(v, bpmAtTick(tickRef.current, tempoMapRef.current)));
        }
        // Show what is now in force: an invalid entry reverts, and the rate
        // bounds may have moved a valid one.
        setBpmInput(shownBpm().toString());
    };

    /* ── Zoom: Ctrl+wheel and two-finger pinch ──
       Both land in applyView, which writes the refs the canvas reads and grows
       the ghost box before scrolling, so the new offsets are not clamped to the
       old content size. The arithmetic lives in midiZoom.ts. */
    useEffect(() => {
        const piano = pianoRef.current;
        const scroll = scrollRef.current;
        if (!piano || !scroll) return;

        const viewNow = (): PinchView => ({
            tickWidth: tickWidthRef.current,
            keyHeight: keyHeightRef.current,
            scrollLeft: scroll.scrollLeft,
            scrollTop: scroll.scrollTop,
        });

        const applyView = (v: PinchView) => {
            if (v.tickWidth !== tickWidthRef.current) {
                tickWidthRef.current = v.tickWidth;
                if (ghostRef.current) ghostRef.current.style.width = `${maxTickRef.current * v.tickWidth + 600}px`;
            }
            if (v.keyHeight !== keyHeightRef.current) {
                keyHeightRef.current = v.keyHeight;
                if (ghostRef.current) ghostRef.current.style.height = `${TOTAL_KEYS * v.keyHeight}px`;
                // The keys column follows after the re-render (layout effect below).
                setKeyHeight(v.keyHeight);
            }
            scroll.scrollLeft = v.scrollLeft;
            scroll.scrollTop = v.scrollTop;
            piano.scrollTop = scroll.scrollTop;
            if (!isPlayingRef.current) requestAnimationFrame(drawEvent);
        };

        const handlePianoWheel = (e: WheelEvent) => {
            if (!(e.ctrlKey || e.metaKey)) return;
            e.preventDefault();
            const view = viewNow();
            const pointerY = e.clientY - piano.getBoundingClientRect().top;
            const row = (view.scrollTop + pointerY) / view.keyHeight;
            const keyHeight = clampKeyHeight(view.keyHeight * (e.deltaY < 0 ? 1.1 : 0.9));
            applyView({ ...view, keyHeight, scrollTop: row * keyHeight - pointerY });
        };

        const handleScrollWheel = (e: WheelEvent) => {
            if (!(e.ctrlKey || e.metaKey)) return;
            e.preventDefault();
            const view = viewNow();
            const pointerX = e.clientX - scroll.getBoundingClientRect().left;
            const tick = (view.scrollLeft + pointerX) / view.tickWidth;
            const tickWidth = clampTickWidth(view.tickWidth * (e.deltaY < 0 ? 1.1 : 0.9));
            applyView({ ...view, tickWidth, scrollLeft: tick * tickWidth - pointerX });
        };

        /* Pinch. One finger is left to native scrolling (touch-action on both
           elements keeps the browser from zooming the page instead). Any touch
           also pauses auto-scroll, as a mouse press does, so following the
           playhead does not fight the finger. */
        let pinch: PinchStart | null = null;
        let resumeTimer = 0;
        const local = (el: HTMLElement, t: Touch) => {
            const rect = el.getBoundingClientRect();
            return { x: t.clientX - rect.left, y: t.clientY - rect.top };
        };
        const onTouchStart = (el: HTMLElement, allowX: boolean) => (e: TouchEvent) => {
            window.clearTimeout(resumeTimer);
            autoScrollRef.current = false;
            if (e.touches.length < 2) return;
            if (e.cancelable) e.preventDefault();
            pinch = beginPinch(local(el, e.touches[0]), local(el, e.touches[1]), viewNow(), allowX);
        };
        const onTouchMove = (el: HTMLElement) => (e: TouchEvent) => {
            if (!pinch || e.touches.length < 2) return;
            if (e.cancelable) e.preventDefault();
            applyView(pinchView(pinch, local(el, e.touches[0]), local(el, e.touches[1])));
        };
        const onTouchEnd = (e: TouchEvent) => {
            if (e.touches.length < 2) pinch = null;
            if (e.touches.length === 0) {
                resumeTimer = window.setTimeout(() => { autoScrollRef.current = true; }, 500);
            }
        };

        const listeners: [HTMLElement, string, EventListener][] = [
            [piano, 'wheel', handlePianoWheel as EventListener],
            [scroll, 'wheel', handleScrollWheel as EventListener],
            [piano, 'touchstart', onTouchStart(piano, false) as EventListener],
            [scroll, 'touchstart', onTouchStart(scroll, true) as EventListener],
            [piano, 'touchmove', onTouchMove(piano) as EventListener],
            [scroll, 'touchmove', onTouchMove(scroll) as EventListener],
            [piano, 'touchend', onTouchEnd as EventListener],
            [scroll, 'touchend', onTouchEnd as EventListener],
            [piano, 'touchcancel', onTouchEnd as EventListener],
            [scroll, 'touchcancel', onTouchEnd as EventListener],
        ];
        for (const [el, type, fn] of listeners) el.addEventListener(type, fn, { passive: false });

        return () => {
            window.clearTimeout(resumeTimer);
            for (const [el, type, fn] of listeners) el.removeEventListener(type, fn);
        };
    }, []);

    /* The keys column only grows once React has re-rendered it with the new
       key height, so its scroll offset set during the zoom was clamped. */
    useLayoutEffect(() => {
        if (pianoRef.current && scrollRef.current) pianoRef.current.scrollTop = scrollRef.current.scrollTop;
    }, [keyHeight]);


    /* ═══════════════════════════════════════════════════════
       DRAW  –  pure imperative, reads only from refs
       ═══════════════════════════════════════════════════════ */
    const draw = () => {
        /* ── UI updates (use getSongTimeRemaining for accuracy) ── */
        /* ── UI updates ── */
        if (timerRef.current) {
            const currentSec = getPlaybackSeconds();
            const totalSec = totalDurationRef.current;
            timerRef.current.innerText = `${formatTime(currentSec)} / ${formatTime(totalSec)}`;
            const ratio = totalSec > 0 ? currentSec / totalSec : 0;
            if (progressRef.current) progressRef.current.style.width = `${Math.min(100, ratio * 100)}%`;

            if (isPlayingRef.current && totalSec > 0 && currentSec >= totalSec + 0.05) {
                cancelQueuedSounds();
                anchorRef.current = { ...anchorRef.current, positionSec: totalSec, startedAtCtx: Tone.context.currentTime };
                tickRef.current = maxTickRef.current;
                resetSchedulerIndices(totalSec);
                isPlayingRef.current = false;
                setIsPlaying(false);
                onStateChange?.({ tick: maxTickRef.current, isPlaying: false });
                return;
            }

            // Sync visual tick from the same absolute seconds used by the audio scheduler.
            if (isPlayingRef.current) {
                tickRef.current = secondsToTicks(currentSec, tempoMapRef.current, ppqRef.current);
            }
        }
        if (tempoRef.current) {
            const bpm = shownBpm().toString();
            if (tempoRef.current.innerText !== bpm) tempoRef.current.innerText = bpm;
        }

        /* ── Full Mode: Canvas Drawing ── */
        const canvas = canvasRef.current;
        const scroll = scrollRef.current;

        if (canvas && scroll) {
            const ctx = canvas.getContext('2d');
            if (ctx) {
                const currentTick = tickRef.current;
                const TICK_WIDTH = tickWidthRef.current;
                const KEY_HEIGHT = keyHeightRef.current;

                /* ── Canvas sizing ──
                   The canvas covers the scroll layer's viewport only, not the
                   strip its scrollbars take: its CSS box and its bitmap are both
                   set from clientWidth/Height here. A box stretched over the
                   scrollbars scaled every row down the roll and slid the notes
                   off their keys. The bitmap is in device pixels (sharp on
                   phones); drawing below stays in CSS pixels. */
                const W = scroll.clientWidth;
                const H = scroll.clientHeight;
                const dpr = window.devicePixelRatio || 1;
                if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
                    canvas.width = Math.round(W * dpr);
                    canvas.height = Math.round(H * dpr);
                    canvas.style.width = `${W}px`;
                    canvas.style.height = `${H}px`;
                }
                ctx.setTransform(canvas.width / W, 0, 0, canvas.height / H, 0, 0);

                // The grid scrolls a scrollbar's height further than the keys
                // column; this tail evens the two out at the bottom.
                if (pianoTailRef.current) {
                    const bar = `${scroll.offsetHeight - scroll.clientHeight}px`;
                    if (pianoTailRef.current.style.height !== bar) pianoTailRef.current.style.height = bar;
                }

                const sx = scroll.scrollLeft;
                const sy = scroll.scrollTop;
                ctx.clearRect(0, 0, W, H);

                /* ── Grid lines (only visible) ──
                   The whole canvas below is drawing data on the roll's fixed
                   `--media-ground` floor: the octave grid, the note fills and
                   their outlines, and the red playhead. Light-on-dark in both
                   themes on purpose, and out of the cascade's reach regardless -
                   a 2D context takes a parsed colour, not a custom property. */
                ctx.strokeStyle = 'rgba(255,255,255,0.04)';
                ctx.lineWidth = 1;
                const kStart = Math.floor(sy / KEY_HEIGHT);
                const kEnd = Math.min(TOTAL_KEYS - 1, Math.ceil((sy + H) / KEY_HEIGHT));
                for (let k = kStart; k <= kEnd; k++) {
                    const y = k * KEY_HEIGHT - sy;
                    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
                }

                /* ── Notes (viewport culling) ── */
                // Stage 3: Iterate partitioned tracks
                const tracks = notesByTrackRef.current;
                const visibleStartTick = sx / TICK_WIDTH;

                Object.keys(tracks).forEach(trackId => {
                    const notes = tracks[trackId];
                    const colorIndex = notes[0]?.trackIndex ?? 0;
                    const isEnabled = enabledTracksRef.current.has(trackId);

                    let i = findStartIndex(notes, visibleStartTick - maxNoteDurationRef.current);

                    for (let len = notes.length; i < len; i++) {
                        const n = notes[i];
                        const nx = n.startTime * TICK_WIDTH;
                        const nw = Math.max(3, n.duration * TICK_WIDTH);
                        if (nx + nw <= sx || nx >= sx + W) continue;           // horizontal cull
                        const ny = (127 - n.pitch) * KEY_HEIGHT;
                        if (ny + KEY_HEIGHT <= sy || ny >= sy + H) continue;   // vertical cull

                        const dx = nx - sx;
                        const dy = ny - sy;

                        ctx.fillStyle = channelColor(colorIndex);
                        ctx.globalAlpha = isEnabled ? 1.0 : 0.3; // Dim disabled
                        ctx.beginPath();
                        ctx.roundRect(dx, dy + 1, nw, KEY_HEIGHT - 2, 2);
                        ctx.fill();
                        ctx.strokeStyle = isEnabled ? 'rgba(255,255,255,0.15)' : 'rgba(255,255,255,0.05)';
                        ctx.lineWidth = 0.5;
                        ctx.stroke();
                    }
                });
                ctx.globalAlpha = 1.0; // Reset alpha

                /* ── Playhead ── */
                const phx = currentTick * TICK_WIDTH;
                if (phx >= sx && phx <= sx + W) {
                    const dx = phx - sx;
                    ctx.save();
                    ctx.strokeStyle = '#ff4444';
                    ctx.shadowBlur = 10;
                    ctx.shadowColor = '#ff4444';
                    ctx.lineWidth = 2;
                    ctx.beginPath(); ctx.moveTo(dx, 0); ctx.lineTo(dx, H); ctx.stroke();
                    ctx.restore();
                }

                /* ── Auto-scroll ── */
                if (isPlayingRef.current && autoScrollRef.current) {
                    // Only auto-scroll if the playhead is currently inside the visible screen bounds (with a small buffer for precision)
                    if (phx >= sx && phx <= sx + W + 10) {
                        if (phx > sx + W * 0.3) {
                            // Smoothly slide: keep the playhead at exactly the 30% mark of the screen
                            scroll.scrollLeft = phx - W * 0.3;
                        }
                    }
                }
            }
        }

        /* ── Schedule next frame ── */
        if (isPlayingRef.current) {
            rafRef.current = requestAnimationFrame(draw);
        }
    };

    // `draw` is re-created every render because it closes over onStateChange,
    // but the effects that trigger a repaint must not re-run for that (they
    // bind listeners once or start the rAF loop when playback starts). They
    // paint through this event, which always calls the latest `draw`.
    const drawEvent = useEffectEvent(draw);

    /* keep isPlayingRef in sync and restart loop if needed */
    useEffect(() => {
        isPlayingRef.current = isPlaying;
        if (isPlaying) {
            drawEvent();
        }
    }, [isPlaying]);

    /* ═══════════════════════════════════════════════════════
       INIT  –  load MIDI + instruments
       ═══════════════════════════════════════════════════════ */
    // The loader is keyed on the file only. It reads the volume once, when it
    // creates the master gain; later changes reach that node through the
    // volume effect. Reading it through an event keeps the loader from
    // restarting (refetching every instrument) on each slider move. The synth
    // voices take their settings from liteOptionsRef.
    const readSynthSettings = useEffectEvent(() => ({ volume }));
    useEffect(() => {
        let dead = false;

        const init = async () => {
            setLoading(true);
            setLoadError(null);


            // Initialize Master Gain for WAF if not already
            if (!masterGainRef.current) {
                const rawCtx = Tone.context.rawContext as AudioContext;
                if (rawCtx) {
                    masterGainRef.current = rawCtx.createGain();
                    masterGainRef.current.connect(rawCtx.destination);
                    masterGainRef.current.gain.value = readSynthSettings().volume;
                }
            }
            try {
                /* Fetch MIDI binary */
                let buf: ArrayBuffer;
                let musicXmlText: string | null = null;
                if (initialData) {
                    if (initialData instanceof ArrayBuffer) {
                        buf = initialData;
                    } else {
                        musicXmlText = initialData;
                        buf = new TextEncoder().encode(initialData).buffer;
                    }
                } else {
                const fetchUrl = buildContentUrl(fileUuid, shareToken);

                    const res = await apiFetch(fetchUrl);
                    if (dead) return;
                    buf = await res.arrayBuffer();
                }

                if (dead) return;

                if (isMusicXmlFile(filename)) {
                    try {
                        if (filename.toLowerCase().endsWith('.mxl')) {
                            throw new Error('MXL archives are converted through the fallback converter.');
                        }
                        const xml = musicXmlText || new TextDecoder('utf-8').decode(buf).replace(/^\uFEFF/, '');
                        buf = MusicXmlPlaybackService.toMidiArrayBuffer(xml);
                    } catch (e) {
                        console.warn('Direct MusicXML playback conversion failed, falling back to Utaformatix:', e);
                        try {
                            const file = new File([buf], filename);
                            const result = await UtaformatixService.convert(file, 'mid');
                            buf = await result.blob.arrayBuffer();
                        } catch (fallbackError) {
                            console.error('MusicXML conversion error:', fallbackError);
                            throw new Error(fallbackError instanceof Error ? fallbackError.message : 'MusicXML conversion failed');
                        }
                    }
                }

                /* Parse into a Tone.js Midi, pairing notes in linear time (PA-326) */
                const midi = parseMidiLinear(buf);

                // The ppq and tempo map come from the header's own division word:
                // for an SMPTE file @tonejs/midi leaves ppq undefined, and every
                // time (and midi.duration) came out NaN (timingBasis).
                const timing = timingBasis(
                    readTimeDivision(new Uint8Array(buf, 0, Math.min(buf.byteLength, 14))),
                    midi.header.ppq,
                    midi.header.tempos.map(t => ({ ticks: t.ticks, bpm: t.bpm })),
                );
                const ppq = timing.ppq;
                const tMap = buildTempoMap(timing.tempos, ppq);
                tempoMapRef.current = tMap;
                // A new file plays at its own tempo until Set Tempo says otherwise.
                anchorRef.current = { ...anchorRef.current, rate: 1 };

                ppqRef.current = ppq;
                maxTickRef.current = midi.durationTicks;

                const allNotes: MidiNote[] = [];
                const byTrack: Record<string, MidiNote[]> = {}; // UI
                const byInstrument: Record<string, MidiNote[]> = {}; // Scheduler
                const trackInfoMap: Record<string, TrackInfo> = {};

                // Initialize WAF Player (Dynamic Script Load)

                // Initialize WAF Player (Dynamic Script Load)
                if (!wafPlayerRef.current) {
                    if (!(window as any).WebAudioFontPlayer) {
                        try {
                            await new Promise<void>((resolve, reject) => {
                                const script = document.createElement('script');
                                script.src = '/WebAudioFontPlayer.js';
                                script.onload = () => resolve();
                                script.onerror = () => reject(new Error('Failed to load WebAudioFontPlayer.js'));
                                document.head.appendChild(script);
                            });
                        } catch (e) {
                            console.error(e);
                        }
                    }

                    const WAF = (window as any).WebAudioFontPlayer;
                    if (WAF) {
                        wafPlayerRef.current = new WAF();
                    } else {
                        console.error('WebAudioFontPlayer not found in window even after script load');
                        // Fallback or retry?
                    }
                }
                const player = wafPlayerRef.current;
                // Drum files are one per percussion note; the loader's catalogue
                // says which variants exist for each note (drumPresetName).
                const drumCatalog: string[] = player?.loader?.drumKeys?.() ?? [];

                /* 1. Collect Global Program Changes per Channel */
                const channelPrograms: Record<number, { ticks: number, number: number }[]> = {};

                midi.tracks.forEach(track => {
                    const progChanges: any[] = (track as any).programChanges || [];
                    progChanges.forEach(pc => {
                        const channel = pc.channel !== undefined ? pc.channel : track.channel;
                        if (!channelPrograms[channel]) channelPrograms[channel] = [];
                        channelPrograms[channel].push({ ticks: pc.ticks, number: pc.number });
                    });
                });

                // Sort the program changes for each channel
                Object.keys(channelPrograms).forEach(chKey => {
                    channelPrograms[parseInt(chKey)].sort((a, b) => a.ticks - b.ticks);
                });

                // Helper to resolve the correct instrument per-note based on the global channel timeline
                // O(log N) binary search
                const resolveProgram = (channel: number, tick: number, fallback: number): number => {
                    const changes = channelPrograms[channel];
                    if (!changes || changes.length === 0) return fallback;

                    if (tick < changes[0].ticks) return fallback;
                    if (tick >= changes[changes.length - 1].ticks) return changes[changes.length - 1].number;

                    let low = 0;
                    let high = changes.length - 1;
                    let ans = fallback;

                    while (low <= high) {
                        const mid = (low + high) >>> 1;
                        if (changes[mid].ticks <= tick) {
                            ans = changes[mid].number;
                            low = mid + 1;
                        } else {
                            high = mid - 1;
                        }
                    }
                    return ans;
                };

                /* 2. Extract Notes & Identify required instruments */
                const requiredPresets = new Set<string>();
                let maxDuration = 0;
                midi.tracks.forEach((track, trackIndex) => {
                    if (track.notes.length === 0) return;

                    const fallbackChannel = typeof track.channel === 'number' ? track.channel : 0;
                    const fallbackProgram = typeof track.instrument?.number === 'number' ? track.instrument.number : 0;
                    const trackName = track.name || track.instrument?.name || `Track ${trackIndex + 1}`;
                    const instrumentName = track.instrument?.name || trackName;
                    const trackId = `track-${trackIndex}`;

                    track.notes.forEach(n => {
                        const rawChannel = (n as any).channel !== undefined ? (n as any).channel : fallbackChannel;
                        const channel = typeof rawChannel === 'number' ? rawChannel : fallbackChannel;

                        const sSec = ticksToSeconds(n.ticks, tMap, ppq);
                        const eSec = ticksToSeconds(n.ticks + n.durationTicks, tMap, ppq);
                        const isPercussion = track.instrument.percussion || channel === 9;

                        // Find the most recent Program Change event globally for this channel
                        const instNumber = resolveProgram(channel, n.ticks, fallbackProgram);
                        // One WebAudioFont file per melodic program, one per percussion note.
                        const presetName = isPercussion
                            ? drumPresetName(n.midi, drumCatalog)
                            : melodicPresetName(instNumber);

                        if (!trackInfoMap[trackId]) {
                            trackInfoMap[trackId] = {
                                id: trackId,
                                index: trackIndex,
                                name: trackName,
                                instrumentName,
                                channel,
                                instrumentNumber: instNumber,
                                isPercussion,
                            };
                        }

                        const note: MidiNote = {
                            pitch: n.midi,
                            startTime: n.ticks,
                            duration: n.durationTicks,
                            startTimeSec: sSec,
                            durationSec: eSec - sSec,
                            channel: channel,
                            velocity: n.velocity,
                            instrumentNumber: instNumber, // resolved globally per-note
                            isPercussion: isPercussion,
                            presetName,
                            trackId,
                            trackIndex,
                            trackName,
                        };

                        if (n.durationTicks > maxDuration) maxDuration = n.durationTicks;

                        allNotes.push(note);
                        if (!byTrack[trackId]) byTrack[trackId] = [];
                        byTrack[trackId].push(note);

                        const instKey = `${trackId}_${instNumber}_${isPercussion ? 1 : 0}`;
                        if (!byInstrument[instKey]) byInstrument[instKey] = [];
                        byInstrument[instKey].push(note);

                        if (presetName) requiredPresets.add(presetName);
                    });
                });

                allNotes.sort((a, b) => a.startTime - b.startTime);
                Object.values(byTrack).forEach(list => list.sort((a, b) => a.startTime - b.startTime));
                Object.values(byInstrument).forEach(list => list.sort((a, b) => a.startTime - b.startTime));

                notesRef.current = allNotes;
                notesByTrackRef.current = byTrack;
                notesByInstrumentRef.current = byInstrument;
                maxNoteDurationRef.current = maxDuration;
                // Not spread into Math.max: past ~130 000 notes the arguments
                // overflow the stack and the file would not open (PA-213).
                totalDurationRef.current = Math.max(
                    ticksToSeconds(midi.durationTicks, tMap, ppq),
                    arrayMax(allNotes, note => note.startTimeSec + note.durationSec)
                );

                const initialIndices: Record<string, number> = {};
                Object.keys(byInstrument).forEach(k => initialIndices[k] = 0);
                nextNoteIndicesRef.current = initialIndices;

                const sortedTracks = Object.values(trackInfoMap).sort((a, b) => a.index - b.index);
                setActiveTracks(sortedTracks);
                const initialEnabled = new Set(sortedTracks.map(track => track.id));
                setEnabledTracks(initialEnabled);
                enabledTracksRef.current = initialEnabled;

                /* Load Instruments */
                const actx = Tone.context; // Usage of Tone's context wrapper
                // We need the raw context for WAF, but Tone.context is good?
                // WAF expects AudioContext.
                // Tone.context.rawContext is the native one.
                const rawCtx = actx.rawContext as AudioContext;

                // Create the fallback Tone voices (used when WAF instruments fail to load)
                if (!fallbackSynthRef.current || !fallbackNoiseRef.current) resetLiteVoices();

                // With no soundfont host to ask, skip the loads outright. Every
                // track then falls back to the synth voices below, and the banner
                // tells the listener why the playback sounds different.
                //
                // Each preset is awaited on its own (loadWafPreset): a missing
                // file fails fast and only silences the notes that use it.
                const soundfontBase = soundfontBaseRef.current;
                const presetsToLoad = soundfontBase && player ? Array.from(requiredPresets) : [];

                await Promise.all(presetsToLoad.map(async (name) => {
                    if (instrumentsRef.current[name]) return;
                    const preset = await loadWafPreset(player, rawCtx, `${soundfontBase}${name}.js`, presetVariableName(name));
                    if (dead) return;
                    if (!preset) console.warn(`Soundfont preset ${name} unavailable, using the synth voice for it`);
                    // null pins the fallback for this preset. Nothing rewrites the
                    // entry later, so a slow file cannot switch the sound mid-song.
                    instrumentsRef.current[name] = preset;
                }));

                if (dead) return;

                /* (Tracks already processed earlier for presets and partitions) */

                // Determine which tracks fell back to Tone.Synth ("Lite" mode)
                const liteSet = new Set<string>();
                Object.keys(byTrack).forEach(trackId => {
                    const hasMissing = byTrack[trackId].some(n => !n.presetName || !instrumentsRef.current[n.presetName]);
                    if (hasMissing) liteSet.add(trackId);
                });
                setLiteTracks(liteSet);

                // Resize ghost
                if (ghostRef.current) {
                    ghostRef.current.style.width = `${maxTickRef.current * tickWidthRef.current + 600}px`;
                }

                /* Scroll to average pitch */
                if (allNotes.length > 0) {
                    const avg = allNotes.reduce((s, n) => s + n.pitch, 0) / allNotes.length;
                    setTimeout(() => {
                        if (dead) return;
                        const sc = scrollRef.current;
                        if (sc) {
                            sc.scrollTop = (127 - avg) * keyHeightRef.current - sc.clientHeight / 2;
                        }
                    }, 300);
                }

                // Initialize default position. If the listener pressed play while
                // the presets were still loading, leave the running clock alone
                // rather than yanking the song back to the top.
                if (!isPlayingRef.current) {
                    syncPlaybackPosition(0);
                    resetSchedulerIndices(anchorRef.current.positionSec);
                }

                setLoading(false);
                requestAnimationFrame(drawEvent);

            } catch (err) {
                console.error('MIDI Init Error:', err);
                setLoadError(err instanceof Error ? err.message : String(err));
                setLoading(false);
            }
        };

        init();

        return () => {
            dead = true;
            cancelAnimationFrame(rafRef.current);
            cancelWafQueue();
            disposeLiteVoices();
        };
    }, [fileUuid, filename, initialData, shareToken, shareSubPath]);

    // Sync external play/pause and seek/position changes from props
    // The transport helpers are re-created every render; the effect reaches
    // the current ones through this event and re-runs only when a prop moves.
    const syncFromProps = useEffectEvent(() => {
        // Sync playback state (play / pause)
        if (initialPlaying !== isPlayingRef.current) {
            if (initialPlaying) startPlayback();
            else pausePlayback();
        }

        // Sync playback position (tick)
        if (Math.abs(tickRef.current - initialTick) > 1) {
            seekToTick(initialTick);
        }
    });
    useEffect(() => {
        if (loading || loadError) return;
        syncFromProps();
    }, [initialTick, initialPlaying, loading, loadError]);

    /* ── Scheduler loop ──
       `pumpScheduler` is re-created every render (it closes over the latest
       refs only, but so does everything in this component); the loop binds
       once per play state and reaches the current body through this event.

       Two clocks drive it. The page interval is the tight one, but a hidden
       tab gets its timers cut to one a second (Chrome does so until the page
       has made a sound), which is further than the queue reaches: every note
       was dropped and the song ran on in silence. Tone's context emits `tick`
       from a Worker, whose timers are not throttled, so the queue keeps up in
       the background too. Either caller only queues what is not queued yet.
       Coming back to the front also pumps once, so a catch-up happens before
       the first frame is drawn. */
    const pumpSchedulerEvent = useEffectEvent(pumpScheduler);
    useEffect(() => {
        if (!isPlaying) return;
        const pump = () => pumpSchedulerEvent();
        const onVisibility = () => {
            if (document.visibilityState === 'visible') pump();
        };
        const context = Tone.context;
        pump();
        const interval = setInterval(pump, LOOKAHEAD_MS);
        context.on('tick', pump);
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
            clearInterval(interval);
            context.off('tick', pump);
            document.removeEventListener('visibilitychange', onVisibility);
        };
    }, [isPlaying]);

    /* ── Volume ── */
    useEffect(() => {
        // Update Tone volume
        Tone.Destination.volume.rampTo(Math.log10(Math.max(0.0001, volume)) * 20, 0.1);

        // Update WAF volume
        if (masterGainRef.current) {
            masterGainRef.current.gain.setTargetAtTime(volume, Tone.context.currentTime, 0.1);
        }
    }, [volume]);

    /* ── Controls ── */
    const togglePlay = async () => {
        if (Tone.context.state !== 'running') await Tone.start();

        if (isPlayingRef.current) {
            const currentTick = pausePlayback();
            if (onStateChange) onStateChange({ tick: currentTick, isPlaying: false });
        } else {
            const startTick = startPlayback();
            if (onStateChange) onStateChange({ tick: startTick, isPlaying: true });
        }
    };

    // The Space handler below is bound once per `compact`; it calls the latest
    // `togglePlay` (which closes over onStateChange) through this event rather
    // than re-binding the window listener every render.
    const togglePlayEvent = useEffectEvent(togglePlay);

    /* ── Space Play/Pause (full mode only) ── */
    useEffect(() => {
        if (compact) return; // No space key control for compact/preview mode

        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === ' ' && !e.repeat) {
                // Ignore if typing in input/textarea
                const target = e.target as HTMLElement;
                if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') return;

                e.preventDefault();
                togglePlayEvent();
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [compact]);

    const toggleTrack = (trackId: string, e: React.MouseEvent) => {
        e.stopPropagation();

        setEnabledTracks(prev => {
            const newSet = new Set(prev);
            if (e.shiftKey) {
                // Solo behavior
                if (newSet.size === 1 && newSet.has(trackId)) {
                    // Already soloed this one, maybe restore all?
                    // For now, keep it as is (solo mode).
                } else {
                    newSet.clear();
                    newSet.add(trackId);
                }
            } else {
                // Toggle behavior
                if (newSet.has(trackId)) {
                    newSet.delete(trackId);
                } else {
                    newSet.add(trackId);
                }
            }
            // Sync ref immediately
            enabledTracksRef.current = newSet;
            return newSet;
        });
    };

    const stopPlay = () => {
        isPlayingRef.current = false;
        setIsPlaying(false);
        seekToTick(0); // paused now, so this also repaints
        if (scrollRef.current) scrollRef.current.scrollLeft = 0;
        if (onStateChange) onStateChange({ tick: 0, isPlaying: false });
    };

    /* ── Piano keys (memoised) ── */
    const pianoKeys = useMemo(() => {
        const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
        return Array.from({ length: TOTAL_KEYS }, (_, i) => {
            const pitch = 127 - i;
            return {
                pitch,
                label: `${names[pitch % 12]}${Math.floor(pitch / 12) - 1}`,
                black: names[pitch % 12].includes('#'),
            };
        });
    }, []);

    /* ═══════════════════════════════════════════════════════
       COMPACT RENDER (sidebar preview – no piano roll)
       ═══════════════════════════════════════════════════════ */
    if (compact) {
        return (
            <div className="vw-card" style={{
                width: '100%',
                display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 'var(--space-5)',
            }}>
                {/* Icon + Filename */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                    <Music size={20} color="var(--accent-primary)" />
                    <span className="ui-text-ellipsis" style={{
                        fontSize: 'var(--text-3)',
 fontWeight: 'var(--weight-bold)',
 color: 'var(--text-primary)',
                        maxWidth: '180px',
}}>{filename}</span>
                </div>

                {loadError ? (
                    <div style={{ color: 'var(--danger)', fontSize: 'var(--text-2)', lineHeight: 'var(--leading-normal)', textAlign: 'center', padding: 'var(--space-4) 0' }}>
                        {t('preview.audio.scorePlaybackFailed')}: {loadError}
                    </div>
                ) : loading ? (
                    <div style={{
                        display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 'var(--space-4)',
                        padding: 'var(--space-4) 0',
                    }}>
                        <div className="animate-spin" style={{
                            width: 24, height: 24,
                            border: '2px solid var(--accent-soft)',
                            borderTopColor: 'var(--accent-primary)',
                            borderRadius: '50%',
                        }} />
                        <div style={{ fontSize: 'var(--text-1)', fontWeight: 'var(--weight-bold)', color: 'var(--text-secondary)', letterSpacing: '0.05em' }}>{t('preview.audio.bootingSynth')}</div>
                    </div>
                ) : (
                    <>
                        {/* Controls row */}
                        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                            <PlaybackToggleButton
                                isPlaying={isPlaying}
                                onClick={togglePlay}
                                size={40}
                                iconSize={16}
                                style={{ boxShadow: '0 4px 16px var(--accent-border)' }}
                            />
                            <button onClick={stopPlay} className="ui-icon-button ui-icon-button--round" style={{
                                width: 36, height: 36,
                            }}>
                                <Square size={12} fill="currentColor" />
                            </button>
                        </div>

                        {/* Timer */}
                        <div ref={timerRef} style={{
                            fontSize: 'var(--text-3)', fontWeight: 'var(--weight-bold)', fontFamily: 'var(--font-mono)',
                            color: 'var(--accent-primary)',
                        }}>0:00 / 0:00</div>

                        {/* BPM + Volume */}
                        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-5)' }}>
                            <div style={{ position: 'relative' }}>
                                <div
                                    onClick={handleBpmClick}
                                    style={{
                                        fontSize: 'var(--text-1)', fontWeight: 'var(--weight-bold)', fontFamily: 'var(--font-mono)',
                                        color: 'var(--warning)', display: 'flex', alignItems: 'center', gap: 'var(--space-2)',
                                        cursor: 'pointer'
                                    }}
                                >
                                    <span style={{ opacity: 0.6 }}>BPM</span>
                                    <span ref={tempoRef}>---</span>
                                </div>
                                {isEditingBpm && (
                                    <>
                                        <div
                                            onClick={() => setIsEditingBpm(false)}
                                            style={{ position: 'fixed', inset: 0, zIndex: 90, cursor: 'default' }}
                                        />
                                        {/* `.glass` dropped rather than overridden: the
                                            three declarations below were already
                                            replacing its fill, border and radius, which
                                            left the class contributing only its blur
                                            (index.css says as much next to
                                            `.ui-outline-action`). A tempo field over the
                                            piano roll has to be opaque, so it takes
                                            `--panel-strong` outright. */}
                                        <div style={{
                                            position: 'absolute', top: 'calc(100% + 12px)', left: '50%', transform: 'translateX(-50%)',
                                            padding: 'var(--space-5)', zIndex: 100, display: 'flex', flexDirection: 'column', alignItems: 'center',
                                            gap: 'var(--space-4)', minWidth: 80, border: '1px solid var(--border-color)',
                                            background: 'var(--panel-strong)', backdropFilter: 'var(--glass-blur)',
                                            boxShadow: 'var(--shadow-lg)', borderRadius: 'var(--radius-3)'
                                        }}>
                                            <span style={{ fontSize: 'var(--text-1)', fontWeight: 'var(--weight-bold)', color: 'var(--text-muted)', textTransform: 'uppercase' }}>{t('preview.audio.setTempo')}</span>
                                            <input
                                                type="text"
                                                value={bpmInput}
                                                onChange={(e) => setBpmInput(e.target.value)}
                                                onBlur={applyBpm}
                                                onKeyDown={(e) => {
                                                    if (e.key === 'Enter') {
                                                        applyBpm();
                                                        setIsEditingBpm(false);
                                                    }
                                                }}
                                                autoFocus
                                                style={{
                                                    background: 'var(--bar-sunken)',
                                                    border: '1px solid var(--border-color)',
                                                    borderRadius: 'var(--radius-1)',
                                                    color: 'var(--warning)',
                                                    fontSize: 'var(--text-4)',
                                                    fontWeight: 'var(--weight-bold)',
                                                    fontFamily: 'var(--font-mono)',
                                                    width: '70px',
                                                    textAlign: 'center',
                                                    padding: 'var(--space-3)',
                                                    // no-outline: autoFocus edit field that exists only while editing; the caret is the mark
                                                    outline: 'none',
                                                }}
                                            />
                                        </div>
                                    </>
                                )}
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                                <Volume2 size={13} color="var(--text-secondary)" />
                                <input type="range" min="0" max="1" step="0.01" value={volume}
                                    onChange={e => setVolume(parseFloat(e.target.value))}
                                    onDoubleClick={() => setVolume(0.6)}
                                    style={{ width: 70, accentColor: 'var(--accent-primary)', height: 4, cursor: 'pointer' }}
                                />
                            </div>
                        </div>

                        {/* Progress bar */}
                        <div style={{
                            width: '100%', height: 4, background: 'var(--surface-hover)', borderRadius: 'var(--radius-1)',
                        }}>
                            <div ref={progressRef} style={{
                                width: '0%', height: '100%', borderRadius: 'var(--radius-1)',
                                background: 'var(--accent-primary)',
                            }} />
                        </div>
                    </>
                )}
            </div>
        );
    }

    /* ═══════════════════════════════════════════════════════
       FULL RENDER
       ═══════════════════════════════════════════════════════ */
    return (
        <div className="vw-shell" style={{
            minHeight: '400px',
            borderRadius: 'var(--radius-4)',
            border: '1px solid var(--border-color)',
            boxShadow: 'var(--shadow-lg)',
        }}>
            {/* Playback still works without the soundfont host, on synth
                voices — but it sounds different enough that silently
                substituting them is the wrong answer. */}
            {!soundfontService.isLoading && !soundfontService.available && (
                <div className="midi-daw-soundfont-missing">
                    <ExternalServiceUnavailable
                        service="soundfont"
                        state={soundfontService}
                        compact
                        detail={t('preview.audio.soundfontFallbackDetail')}
                    />
                </div>
            )}

            {/* ── TRANSPORT BAR ──
                `.vw-bar--wrap` because this bar carries eight controls and the
                player is often 300px wide in a sidebar: it wraps rather than
                squeezing them to nothing. */}
            <div className="vw-bar vw-bar--wrap" style={{ zIndex: 50 }}>
                {/* Title */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', flex: '1 0 auto' }}>
                    <Music size={16} color="var(--accent-primary)" style={{ opacity: 0.8 }} />
                    <span className="ui-text-ellipsis" style={{
                        fontSize: 'var(--text-3)',
 fontWeight: 'var(--weight-bold)',
 maxWidth: '160px',
}}>{filename}</span>
                </div>

                {/* Controls */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', flexWrap: 'wrap' }}>
                    <PlaybackToggleButton
                        isPlaying={isPlaying}
                        onClick={togglePlay}
                        size={34}
                        iconSize={14}
                    />
                    <button onClick={stopPlay} className="ui-icon-button ui-icon-button--round" style={{
                        width: 34, height: 34,
                    }}>
                        <Square size={12} fill="currentColor" />
                    </button>

                    {/* Timer */}
                    <div ref={timerRef} style={{
                        background: 'var(--bar-sunken)', padding: 'var(--space-2) var(--space-4)', borderRadius: 'var(--radius-1)',
                        fontSize: 'var(--text-2)', fontWeight: 'var(--weight-bold)', fontFamily: 'var(--font-mono)',
                        color: 'var(--accent-primary)', border: '1px solid var(--border-hairline)',
                        minWidth: 120, textAlign: 'center',
                    }}>0:00 / 0:00</div>

                    {/* BPM */}
                    <div style={{ position: 'relative' }}>
                        <div
                            onClick={handleBpmClick}
                            style={{
                                background: 'var(--warning-soft)', padding: 'var(--space-2) var(--space-4)', borderRadius: 'var(--radius-1)',
                                fontSize: 'var(--text-1)', fontWeight: 'var(--weight-bold)', fontFamily: 'var(--font-mono)',
                                color: 'var(--warning)', border: '1px solid var(--warning-border)',
                                display: 'flex', alignItems: 'center', gap: 'var(--space-2)',
                                cursor: 'pointer'
                            }}
                        >
                            <span style={{ opacity: 0.6 }}>BPM</span>
                            <span ref={tempoRef}>---</span>
                        </div>
                        {isEditingBpm && (
                            <>
                                <div
                                    onClick={() => setIsEditingBpm(false)}
                                    style={{ position: 'fixed', inset: 0, zIndex: 90, cursor: 'default' }}
                                />
                                <div style={{
                                    position: 'absolute', top: 'calc(100% + 12px)', left: '50%', transform: 'translateX(-50%)',
                                    padding: 'var(--space-5)', zIndex: 100, display: 'flex', flexDirection: 'column', alignItems: 'center',
                                    gap: 'var(--space-4)', minWidth: 80, border: '1px solid var(--border-color)',
                                    background: 'var(--panel-strong)', backdropFilter: 'var(--glass-blur)',
                                    boxShadow: 'var(--shadow-lg)', borderRadius: 'var(--radius-3)'
                                }}>
                                    <span style={{ fontSize: 'var(--text-1)', fontWeight: 'var(--weight-bold)', color: 'var(--text-muted)', textTransform: 'uppercase' }}>{t('preview.audio.setTempo')}</span>
                                    <input
                                        type="text"
                                        value={bpmInput}
                                        onChange={(e) => setBpmInput(e.target.value)}
                                        onBlur={applyBpm}
                                        onKeyDown={(e) => {
                                            if (e.key === 'Enter') {
                                                applyBpm();
                                                setIsEditingBpm(false);
                                            }
                                        }}
                                        autoFocus
                                        style={{
                                            background: 'var(--bar-sunken)',
                                            border: '1px solid var(--border-color)',
                                            borderRadius: 'var(--radius-1)',
                                            color: 'var(--warning)',
                                            fontSize: 'var(--text-4)',
                                            fontWeight: 'var(--weight-bold)',
                                            fontFamily: 'var(--font-mono)',
                                            width: '70px',
                                            textAlign: 'center',
                                            padding: 'var(--space-3)',
                                            // no-outline: autoFocus edit field that exists only while editing; the caret is the mark
                                            outline: 'none',
                                        }}
                                    />
                                </div>
                            </>
                        )}
                    </div>

                    {/* Volume */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', width: 140, marginLeft: 'auto' }}>
                        <Volume2 size={14} color="var(--text-secondary)" style={{ flexShrink: 0 }} />
                        <input type="range" min="0" max="1" step="0.01" value={volume}
                            onChange={e => setVolume(parseFloat(e.target.value))}
                            onDoubleClick={() => setVolume(0.6)}
                            style={{ flex: 1, accentColor: 'var(--accent-primary)', height: 4, cursor: 'pointer' }}
                        />
                    </div>
                </div>
            </div>

            {/* ── PIANO ROLL ── */}
            <div style={{ flex: 1, display: 'flex', overflow: 'hidden', minHeight: 300, position: 'relative' }}>

                {/* Piano keys column.

                    Left as literals on purpose: this column is a drawing of a
                    keyboard, and a keyboard's keys are white and black in any
                    room. It is furniture of the roll beside it rather than
                    chrome, so it does not follow the theme - the same judgement
                    as the note colours the canvas paints. */}
                <div ref={pianoRef} className="scrollbar-hidden" style={{
                    width: 52, flexShrink: 0, background: '#151520',
                    borderRight: '1px solid #000', overflowY: 'auto', zIndex: 20,
                    touchAction: 'pan-y',
                }}
                    onScroll={e => {
                        if (scrollRef.current) scrollRef.current.scrollTop = e.currentTarget.scrollTop;
                    }}
                >
                    {pianoKeys.map(k => (
                        <div key={k.pitch} style={{
                            height: keyHeight, width: '100%',
                            background: k.black ? '#0a0a0f' : '#cbd5e1',
                            borderBottom: '1px solid rgba(0,0,0,0.08)',
                            display: 'flex', alignItems: 'center', justifyContent: 'flex-end',
                            paddingRight: 'var(--space-2)', fontSize: 'var(--text-1)', fontWeight: 'var(--weight-bold)',
                            color: k.black ? '#475569' : '#1e293b',
                        }}>
                            {!k.black && k.label.startsWith('C') ? k.label : ''}
                        </div>
                    ))}
                    <div ref={pianoTailRef} />
                </div>

                {/* Grid wrapper (relative container for scroll + canvas).
                    `--media-ground` for the same reason the video stage uses it:
                    what is drawn on this floor is the file speaking, and it is
                    judged against a constant rather than against the chrome. */}
                <div style={{ flex: 1, position: 'relative', background: 'var(--media-ground)', overflow: 'hidden' }}>

                    {/* Scroll layer – only ghost box inside */}
                    <div
                        ref={scrollRef}
                        className="vw-scroll"
                        style={{ position: 'absolute', inset: 0, overflow: 'auto', zIndex: 1, touchAction: 'pan-x pan-y' }}
                        onScroll={() => {
                            if (pianoRef.current && scrollRef.current) {
                                pianoRef.current.scrollTop = scrollRef.current.scrollTop;
                            }
                            if (!isPlayingRef.current) requestAnimationFrame(draw);
                        }}
                        onMouseDown={(e) => {
                            const target = e.currentTarget;
                            const rect = target.getBoundingClientRect();

                            // Temporarily disable auto-scroll while interacting with the piano roll or scrollbar
                            autoScrollRef.current = false;

                            // Check if the user clicked the scrollbar itself instead of the piano roll
                            if (
                                e.clientX - rect.left >= target.clientWidth ||
                                e.clientY - rect.top >= target.clientHeight
                            ) {
                                return;
                            }

                            // Seeking logic
                            const x = e.clientX - rect.left + target.scrollLeft;
                            const targetTick = Math.max(0, Math.floor(x / tickWidthRef.current));

                            seekToTick(targetTick);
                            if (onStateChange) onStateChange({ tick: targetTick, isPlaying: isPlayingRef.current });
                        }}
                        onMouseUp={() => { setTimeout(() => { autoScrollRef.current = true; }, 500); }}
                    >
                        <div ref={ghostRef} style={{
                            width: '2000px',
                            height: `${TOTAL_KEYS * keyHeight}px`,
                            pointerEvents: 'none',
                        }} />
                    </div>

                    {/* Canvas overlay – sized to the scroll viewport by draw() */}
                    <canvas ref={canvasRef} style={{
                        position: 'absolute', top: 0, left: 0,
                        pointerEvents: 'none', zIndex: 2,
                        imageRendering: 'crisp-edges',
                        display: 'block'
                    }} />


                </div>

                {/* Loading and failure overlays. Both are `.status-pane` rather
                    than another hand-rolled wash, and both keep their z-index:
                    the piano keys column beside them is raised, so a pane left at
                    `z-index: auto` would be painted under it. */}
                {loading && (
                    <div className="status-pane status-pane--filled status-pane--stacked status-pane--overlay" style={{ zIndex: 100 }}>
                        <div className="pulse" style={{ color: 'var(--accent-primary)' }}>
                            <Music size={28} />
                        </div>
                        <div style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', letterSpacing: '0.05em' }}>
                            {t('preview.audio.bootingMidi')}
                        </div>
                    </div>
                )}
                {!loading && loadError && (
                    <div className="status-pane status-pane--filled status-pane--stacked status-pane--padded status-pane--overlay status-pane--error" style={{ zIndex: 100 }}>
                        <Music size={28} />
                        <div style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-bold)' }}>{t('preview.audio.scorePlaybackFailed')}</div>
                        <div style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', maxWidth: 460 }}>{loadError}</div>
                    </div>
                )}
            </div>

            {/* ── PROGRESS BAR ── */}
            <div style={{
                height: 5, background: 'var(--surface-color)', width: '100%',
                position: 'relative', cursor: 'pointer',
            }}>
                <div ref={progressRef} style={{
                    width: '0%', height: '100%',
                    background: 'var(--accent-primary)',
                    boxShadow: '0 0 8px var(--accent-primary)',
                }} />
            </div>

            {/* ── TRACK INFO BAR ── */}
            <div style={{
                height: 34, flexShrink: 0, borderTop: '1px solid var(--border-hairline)',
                background: 'var(--bar-sunken)', backdropFilter: 'blur(10px)',
                display: 'flex', alignItems: 'stretch',
                position: 'relative', zIndex: 10, overflow: 'visible' // Make sure this bar is above the piano roll
            }}>
                <div className="vw-scroll" style={{
                    flex: 1,
                    minWidth: 0,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 'var(--space-4)',
                    overflowX: 'auto',
                    overflowY: 'hidden',
                    padding: '0 var(--space-4) 0 var(--space-6)',
                }}>
                    <div
                        onClick={() => {
                            const newSet = new Set(activeTracks.map(track => track.id));
                            setEnabledTracks(newSet);
                            enabledTracksRef.current = newSet;
                        }}
                        style={{ height: 22, flexShrink: 0, display: 'flex', alignItems: 'center', gap: 'var(--space-3)', opacity: 0.6, cursor: 'pointer', userSelect: 'none' }}
                        title={t('preview.audio.enableAllTracks')}
                    >
                        <Layers size={12} color="var(--accent-primary)" />
                        <span style={{ fontSize: 'var(--text-1)', fontWeight: 'var(--weight-bold)', textTransform: 'uppercase' }}>{t('preview.audio.mixed')}</span>
                    </div>
                    {activeTracks.map((track, displayIndex) => (
                        <div
                            key={track.id}
                            onClick={(e) => toggleTrack(track.id, e)}
                            // Switched on, the chip is tinted with the track's own
                            // note colour - drawing data, passed in as an inline
                            // fill the way `.vw-swatch` takes a layer's colour.
                            // Switched off it falls back to plain chrome.
                            style={{
                                flexShrink: 0,
                                width: 28,
                                height: 22,
                                background: enabledTracks.has(track.id) ? `${channelColor(track.index)}18` : 'var(--surface-color)',
                                borderRadius: 'var(--radius-1)',
                                border: enabledTracks.has(track.id) ? `1px solid ${channelColor(track.index)}40` : '1px solid var(--border-color)',
                                fontSize: 'var(--text-1)', fontWeight: 'var(--weight-bold)',
                                color: enabledTracks.has(track.id) ? channelColor(track.index) : 'var(--text-muted)',
                                cursor: 'pointer',
                                opacity: enabledTracks.has(track.id) ? 1 : 0.5,
                                transition: 'all var(--duration-fast) var(--ease-standard)',
                                userSelect: 'none',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                            }}
                            title={t('preview.audio.trackTooltip', {
                                number: displayIndex + 1,
                                name: track.name,
                                instrument: track.instrumentName,
                                gm: track.instrumentNumber + 1,
                                percussion: track.isPercussion ? ` ${t('preview.audio.percussion')}` : '',
                                channel: track.channel + 1,
                                lite: liteTracks.has(track.id) ? `\n${t('preview.audio.liteMode')}` : ''
                            })}
                            aria-label={t('preview.audio.trackAria', { number: displayIndex + 1, name: track.name })}
                        >
                            {displayIndex + 1}
                        </div>
                    ))}
                </div>

                <div style={{
                    flexShrink: 0,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 'var(--space-4)',
                    padding: '0 var(--space-6) 0 var(--space-4)',
                    borderLeft: '1px solid var(--border-color)',
                    background: 'var(--panel-strong)',
                    // Not one of the `--shadow-*` tokens: this one is cast
                    // sideways, to lift a pinned column over the track chips
                    // scrolling underneath it, and none of the three describe
                    // that geometry.
                    boxShadow: '-12px 0 18px rgba(0,0,0,0.2)',
                    zIndex: 1001,
                }}>

                    {/* ── LITE CUSTOMIZATION PANEL ── */}
                    {(userForcedLite || (activeTracks.length > 0 && liteTracks.size > 0)) && (
                        <div style={{
                            display: 'flex', alignItems: 'center', gap: 'var(--space-5)',
                            flexShrink: 0,
                            zIndex: 1002 // Ensure customization panel is above everything else
                        }}>
                        {/* Oscillator Categorized Selection */}
                        <div style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                            <button
                                onClick={() => setShowWaveSelector(!showWaveSelector)}
                                style={{
                                    background: 'var(--border-hairline)',
                                    color: 'var(--accent-primary)',
                                    border: '1px solid var(--border-color)',
                                    borderRadius: 'var(--radius-1)',
                                    fontSize: 'var(--text-1)',
                                    fontWeight: 'var(--weight-bold)',
                                    padding: 'var(--space-1) var(--space-4)',
                                    cursor: 'pointer',
                                    display: 'flex', alignItems: 'center', gap: 'var(--space-2)',
                                    transition: 'all var(--duration-base)',
                                    textTransform: 'uppercase'
                                }}
                            >
                                <span style={{ opacity: 0.6 }}>{t('preview.audio.wave')}</span>
                                {oscillatorType.replace(/^(fat|am|fm|pwm)/, '').toUpperCase() || oscillatorType.toUpperCase()}
                            </button>

                            {showWaveSelector && (
                                <>
                                    <div
                                        onClick={() => setShowWaveSelector(false)}
                                        style={{ position: 'fixed', inset: 0, zIndex: 1003 }}
                                    />
                                    <div style={{
                                        position: 'absolute', bottom: '100%', right: 0, marginBottom: 'var(--space-4)',
                                        background: 'var(--panel-strong)', border: '1px solid var(--border-color)',
                                        borderRadius: 'var(--radius-3)', padding: 'var(--space-5)', zIndex: 1004,
                                        boxShadow: 'var(--shadow-lg)',
                                        minWidth: 260, backdropFilter: 'var(--glass-blur)'
                                    }}>
                                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 'var(--space-6)' }}>
                                            {Object.entries(OSCILLATOR_CATEGORIES).map(([category, types]) => (
                                                <div key={category} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
                                                    <span style={{ fontSize: 'var(--text-1)', fontWeight: 'var(--weight-bold)', color: 'var(--accent-primary)', opacity: 0.5, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                                                        {category}
                                                    </span>
                                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)' }}>
                                                        {types.map(t => (
                                                            <button
                                                                key={t}
                                                                onClick={() => {
                                                                    setOscillatorType(t);
                                                                    setShowWaveSelector(false);
                                                                }}
                                                                // The selected pill is a solid fill, so it
                                                                // takes `--accent-solid` / `--on-solid`: black
                                                                // ink on `--accent-primary` only reads while
                                                                // the accent is the light theme's pale indigo.
                                                                style={{
                                                                    padding: 'var(--space-2) var(--space-3)', borderRadius: 'var(--radius-1)', border: 'none',
                                                                    background: oscillatorType === t ? 'var(--accent-solid)' : 'var(--surface-color)',
                                                                    color: oscillatorType === t ? 'var(--on-solid)' : 'var(--text-secondary)',
                                                                    fontSize: 'var(--text-1)', fontWeight: 'var(--weight-bold)', cursor: 'pointer',
                                                                    transition: 'all var(--duration-fast)', whiteSpace: 'nowrap'
                                                                }}
                                                            >
                                                                {t.replace(/^(fat|am|fm|pwm)/, '').toUpperCase() || t.toUpperCase()}
                                                            </button>
                                                        ))}
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                </>
                            )}
                        </div>

                        {/* Partials Slider */}
                        {!['pwm', 'pulse'].includes(oscillatorType) && (
                            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', paddingRight: 'var(--space-4)', borderRight: '1px solid var(--border-color)' }}>
                                <span style={{ fontSize: 'var(--text-1)', fontWeight: 'var(--weight-bold)', opacity: 0.4 }}>P</span>
                                <input
                                    type="range"
                                    min={1}
                                    max={8}
                                    step={1}
                                    value={partials}
                                    onChange={(e) => setPartials(parseInt(e.target.value))}
                                    onDoubleClick={() => setPartials(1)}
                                    style={{
                                        width: 40, height: 2, background: 'var(--surface-active)',
                                        appearance: 'none', cursor: 'pointer'
                                    }}
                                    title={t('preview.audio.partialsValue', { count: partials })}
                                />
                                <span style={{ fontSize: 'var(--text-1)', fontWeight: 'var(--weight-bold)', color: 'var(--accent-primary)', width: 12 }}>{partials}</span>
                            </div>
                        )}

                        {/* Waveform Visual Icon */}
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="var(--accent-primary)" strokeWidth="2" style={{ opacity: 0.8 }}>
                            {oscillatorType.includes('sine') && <path d="M2,12 C4,12 6,4 12,12 C18,20 20,12 22,12" />}
                            {oscillatorType.includes('square') && <path d="M2,12 L2,4 L12,4 L12,20 L22,20 L22,12" />}
                            {oscillatorType.includes('triangle') && <path d="M2,12 L7,4 L17,20 L22,12" />}
                            {oscillatorType.includes('sawtooth') && <path d="M2,12 L12,4 L12,20 L22,12" />}
                            {oscillatorType.includes('pwm') && <path d="M2,4 L6,4 L6,20 L18,20 L18,4 L22,4" />}
                            {oscillatorType.includes('pulse') && <path d="M2,4 L4,4 L4,20 L20,20 L20,4 L22,4" />}
                        </svg>

                        {/* ADSR Controls */}
                        <div style={{ display: 'flex', gap: 'var(--space-3)', alignItems: 'center' }}>
                            {(['attack', 'decay', 'sustain', 'release'] as const).map(param => (
                                <div key={param} style={{ position: 'relative' }}>
                                    <button
                                        onClick={() => setEditingAdsrParam(editingAdsrParam === param ? null : param)}
                                        style={{
                                            width: 18, height: 18, borderRadius: '50%', border: 'none',
                                            background: editingAdsrParam === param ? 'var(--accent-solid)' : 'var(--surface-hover)',
                                            color: editingAdsrParam === param ? 'var(--on-solid)' : 'var(--text-muted)',
                                            fontSize: 'var(--text-1)', fontWeight: 'var(--weight-bold)', cursor: 'pointer',
                                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                                            transition: 'all var(--duration-base)'
                                        }}
                                    >
                                        {param[0].toUpperCase()}
                                    </button>

                                    {editingAdsrParam === param && (
                                        <>
                                            <div
                                                onClick={() => setEditingAdsrParam(null)}
                                                style={{ position: 'fixed', inset: 0, zIndex: 1003 }}
                                            />
                                            <div style={{
                                                position: 'absolute', bottom: '100%', left: '50%',
                                                transform: 'translateX(-50%)', marginBottom: 'var(--space-4)',
                                                background: 'var(--panel-strong)', border: '1px solid var(--border-color)',
                                                borderRadius: 'var(--radius-2)', padding: 'var(--space-5) var(--space-4)', zIndex: 1004,
                                                boxShadow: 'var(--shadow-md)',
                                                display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 'var(--space-4)',
                                                backdropFilter: 'var(--glass-blur)'
                                            }}>
                                                <span style={{ fontSize: 'var(--text-1)', fontWeight: 'var(--weight-bold)', color: 'var(--accent-primary)', textTransform: 'uppercase' }}>
                                                    {param}
                                                </span>
                                                <div style={{ height: 100, width: 20, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                                                    <VerticalResetSlider
                                                        min={0}
                                                        max={param === 'sustain' ? 1 : 2}
                                                        step={0.01}
                                                        value={adsr[param]}
                                                        defaultValue={{ attack: 0.01, decay: 0.2, sustain: 0.4, release: 0.3 }[param]}
                                                        onChange={(next) => setAdsr(prev => ({ ...prev, [param]: next }))}
                                                    />
                                                </div>
                                                <span style={{ fontSize: 'var(--text-1)', fontWeight: 'var(--weight-bold)', opacity: 0.9, color: 'var(--accent-primary)' }}>
                                                    {adsr[param].toFixed(2)}
                                                </span>
                                            </div>
                                        </>
                                    )}
                                </div>
                            ))}

                            {/* ADSR Visual Graph */}
                            <svg width="24" height="20" viewBox="0 0 40 20" style={{ opacity: 0.6, marginLeft: 'var(--space-2)' }}>
                                <path
                                    d={`M 0 20 L ${Math.min(10, adsr.attack * 5)} 0 L ${Math.min(20, 10 + adsr.decay * 5)} ${20 * (1 - adsr.sustain)} L 30 ${20 * (1 - adsr.sustain)} L ${Math.min(40, 30 + adsr.release * 5)} 20`}
                                    fill="none"
                                    stroke="var(--accent-primary)"
                                    strokeWidth="1.5"
                                />
                            </svg>
                        </div>
                        </div>
                    )}

                    {/* ── LITE MODE SWITCH ── */}
                    {activeTracks.length > 0 && liteTracks.size < activeTracks.length && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', flexShrink: 0 }}>
                        <span style={{ fontSize: 'var(--text-1)', fontWeight: 'var(--weight-bold)', opacity: 0.6, textTransform: 'uppercase', whiteSpace: 'nowrap' }}>{t('preview.audio.forceLite')}</span>
                        <div
                            onClick={() => setUserForcedLite(!userForcedLite)}
                            style={{
                                width: 22, height: 12, borderRadius: 'var(--radius-1)',
                                background: userForcedLite ? 'var(--accent-primary)' : 'var(--surface-active)',
                                position: 'relative', cursor: 'pointer', transition: 'background var(--duration-base)',
                                border: '1px solid var(--border-hairline)'
                            }}
                        >
                            {/* The knob stays white in both themes, the way a
                                physical switch does; the border and the small
                                shadow are what separate it from a light track. */}
                            <div style={{
                                width: 8, height: 8, borderRadius: '50%', background: 'var(--text-on-accent)',
                                position: 'absolute', top: 1,
                                left: userForcedLite ? 12 : 2,
                                transition: 'left var(--duration-base) var(--ease-standard)',
                                boxShadow: 'var(--shadow-sm)'
                            }} />
                        </div>
                        </div>
                    )}
                </div>
            </div>
        </div >
    );
};

export default MidiDAWPlayer;
