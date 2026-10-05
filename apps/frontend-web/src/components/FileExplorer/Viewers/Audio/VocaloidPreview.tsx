import * as React from 'react';
import { useEffect, useRef, useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { UtaformatixService } from '../../../../services/UtaformatixService';
import type { UfDataDocument } from '../../../../lib/utaformatix-core/UtaformatixProcessor';
import { WorldSynth } from '../../../../lib/webutau/WorldSynth';
import { Voicebank } from '../../../../lib/webutau/Voicebank';
import { TrackPlayer } from '../../../../lib/webutau/TrackPlayer';
import type { RenderedNote } from '../../../../lib/webutau/TrackPlayer';
import { lyricToMorae, moraVowelFallback } from '../../../../lib/webutau/LyricConverter';
import { TempoMap } from '../../../../lib/webutau/TempoMap';
import { Play, Pause, CheckCircle2, Circle, Music, Loader2 } from 'lucide-react';
import { formatMediaTime } from '../../../../utils/fileUtils';
import { buildContentUrl } from '../Common/fileUrls';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';
import { useOwnedAudioContext } from '../Common/useOwnedAudioContext';

interface VocaloidPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
}

type NoteStatus = 'pending' | 'ready' | 'failed';
type RenderedEntry = RenderedNote | 'failed' | 'rest';

interface NoteTime { start: number; end: number; }

const TrackClipPreview: React.FC<{
    notes: any[];
    times: NoteTime[];
    color: string;
    currentTime: number;
    duration: number;
    statuses: NoteStatus[];
    onSeek?: (time: number) => void;
}> = ({ notes, times, color, currentTime, duration, statuses, onSeek }) => {
    const canvasRef = React.useRef<HTMLCanvasElement>(null);

    React.useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        const update = () => {
            const dpr = window.devicePixelRatio || 1;
            const rect = canvas.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return;

            // Set internal and CSS resolution
            const W = Math.round(rect.width);
            const H = Math.round(rect.height);
            canvas.width = Math.round(W * dpr);
            canvas.height = Math.round(H * dpr);
            canvas.style.width = `${W}px`;
            canvas.style.height = `${H}px`;

            ctx.save();
            ctx.scale(dpr, dpr);
            ctx.clearRect(0, 0, W, H);

            if (duration <= 0) { ctx.restore(); return; }
            const align = (v: number) => Math.round(v * dpr) / dpr;

            notes.forEach((note, idx) => {
                const t = times[idx];
                if (!t) return;
                const x = (t.start / duration) * W;
                const w = Math.max(0.7, ((t.end - t.start) / duration) * W);
                const y = H - ((note.key - 24) / (96 - 24)) * H;

                // Drawing data: the note marks carry the track's own hue (or the
                // red that means "this note failed to synthesise"), and the
                // playhead below is the same fixed red the piano roll uses. None
                // of it is re-tinted with the chrome, and a canvas cannot read a
                // custom property in any case.
                const status = statuses[idx];
                if (status === 'failed') {
                    ctx.fillStyle = '#ef4444';
                    ctx.globalAlpha = 0.75;
                } else {
                    ctx.fillStyle = color;
                    ctx.globalAlpha = status === 'ready' ? 0.95 : 0.18;
                }
                ctx.fillRect(align(x), align(y), Math.max(1 / dpr, align(w)), 2.5);
            });

            // Draw Playhead
            const playheadX = (currentTime / duration) * W;
            ctx.fillStyle = '#ff3333';
            ctx.globalAlpha = 1.0;
            ctx.fillRect(align(playheadX) - 0.5, 0, 1.5, H);

            ctx.restore();
        };

        const ro = new ResizeObserver(() => update());
        ro.observe(canvas);
        update();
        return () => ro.disconnect();
    }, [notes, times, color, currentTime, duration, statuses]);

    const handleClick = (e: React.MouseEvent) => {
        if (!onSeek || !canvasRef.current || duration <= 0) return;
        const rect = canvasRef.current.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const targetTime = (x / rect.width) * duration;
        onSeek(Math.max(0, Math.min(duration, targetTime)));
    };

    return <canvas
        ref={canvasRef}
        onClick={handleClick}
        style={{ width: '100%', height: '100%', display: 'block', imageRendering: 'crisp-edges', cursor: 'pointer' }}
    />;
};

export const VocaloidPreview: React.FC<VocaloidPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const [ufData, setUfData] = useState<UfDataDocument | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    // What failed while loading: the file (nothing to show) or the synthesis
    // engine (the notes are shown, silent). Both used to end in a quiet empty
    // player (PA-266).
    const [loadError, setLoadError] = useState<{ stage: 'file' | 'synth'; message: string } | null>(null);
    const [isPlaying, setIsPlaying] = useState(false);
    const [isBuffering, setIsBuffering] = useState(false);
    const [currentTime, setCurrentTime] = useState(0);
    const [duration, setDuration] = useState(0);
    const [trackEnabled, setTrackEnabled] = useState<boolean[]>([]);
    const [selectedTrackIndex, setSelectedTrackIndex] = useState<number>(0);
    const [synthesisProgress, setSynthesisProgress] = useState<NoteStatus[][]>([]);
    const [keyHeight, setKeyHeight] = useState(14);
    const [tickWidth, setTickWidth] = useState(0.15); // px per millisecond

    // Closed on unmount; `audio.signal()` aborts the setup of a preview closed
    // while it was still loading (PA-214).
    const audio = useOwnedAudioContext();
    const worldSynthRef = useRef<WorldSynth | null>(null);
    const voicebankRef = useRef<Voicebank | null>(null);
    const trackPlayerRef = useRef<TrackPlayer | null>(null);
    const tempoMapRef = useRef<TempoMap | null>(null);
    const noteTimesRef = useRef<NoteTime[][]>([]);
    const prevVowelsRef = useRef<(string | null)[][]>([]);
    const renderedNotesRef = useRef<Map<string, RenderedEntry>>(new Map());
    const activeSourcesRef = useRef<{ trackIndex: number; node: AudioBufferSourceNode }[]>([]);
    const isPlayingRef = useRef(false);
    const trackEnabledRef = useRef<boolean[]>([]);
    const transportTimerRef = useRef<number | null>(null);
    const playStateRef = useRef<{ baseTime: number; ctxBase: number; buffering: boolean } | null>(null);
    const synthesisQueueRef = useRef<{ trackIndex: number; noteIndex: number; priority: number }[]>([]);
    const isSynthesizingRef = useRef(false);
    // One token per loaded file, dropped when the file goes away. A synthesis
    // loop belongs to the token it started with and stops as soon as that is
    // not the current one: before, a loop still awaiting a note when the file
    // changed woke up to the next file's queue and kept rendering it with the
    // old file's notes (PA-214).
    const synthRunRef = useRef<object | null>(null);
    const synthesisProgressRef = useRef<NoteStatus[][]>([]);
    const autoScrollRef = useRef(true);
    const keyHeightRef = useRef(14);
    const tickWidthRef = useRef(0.15);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const scrollRef = useRef<HTMLDivElement>(null);
    const pianoRef = useRef<HTMLDivElement>(null);
    const ghostRef = useRef<HTMLDivElement>(null);

    const setNoteStatus = useCallback((trackIdx: number, noteIdx: number, status: NoteStatus) => {
        const ref = synthesisProgressRef.current;
        if (ref[trackIdx]) ref[trackIdx][noteIdx] = status;
        setSynthesisProgress(prev => {
            const next = [...prev];
            const trackStatus = [...(next[trackIdx] || [])];
            trackStatus[noteIdx] = status;
            next[trackIdx] = trackStatus;
            return next;
        });
    }, []);

    // Initialization

    useEffect(() => {
        trackEnabledRef.current = trackEnabled;
    }, [trackEnabled]);

    /** Schedules a single rendered note relative to the running transport. */
    const scheduleNote = useCallback((tIdx: number, nIdx: number, entry: RenderedNote) => {
        const ctx = audio.current();
        const st = playStateRef.current;
        const times = noteTimesRef.current[tIdx]?.[nIdx];
        if (!ctx || !st || !times) return;

        const audioStartSec = times.start - entry.leadMs / 1000;
        const when = st.ctxBase + (audioStartSec - st.baseTime);
        const source = ctx.createBufferSource();
        source.buffer = entry.buffer;
        source.connect(ctx.destination);
        if (when >= ctx.currentTime) {
            source.start(when);
        } else {
            const offset = Math.min(ctx.currentTime - when, entry.buffer.duration);
            source.start(ctx.currentTime, offset);
        }
        activeSourcesRef.current.push({ trackIndex: tIdx, node: source });
    }, [audio]);

    // Drains the queue one task per tick. Written as a loop rather than a
    // self-rescheduling setTimeout chain so the callback can be memoised: the
    // React Compiler bails on a useCallback that refers to its own binding.
    const processSynthesisQueue = useCallback(async (data: UfDataDocument, run: object) => {
        while (run === synthRunRef.current && isSynthesizingRef.current && synthesisQueueRef.current.length > 0) {
            const task = synthesisQueueRef.current.shift()!;
            const key = `${task.trackIndex}_${task.noteIndex}`;

            if (!renderedNotesRef.current.has(key)) {
                const track = data.project.tracks[task.trackIndex];
                const note = track.notes[task.noteIndex];
                const times = noteTimesRef.current[task.trackIndex]?.[task.noteIndex];
                const player = trackPlayerRef.current;

                let entry: RenderedEntry = 'failed';
                if (player && times) {
                    try {
                        const result = await player.renderNote({
                            lyric: note.lyric,
                            note: note.key,
                            lengthMs: (times.end - times.start) * 1000,
                            prevVowel: prevVowelsRef.current[task.trackIndex]?.[task.noteIndex] ?? null,
                        });
                        if (result === 'rest') entry = 'rest';
                        else if (result) entry = result;
                    } catch (e) {
                        console.warn(`VocaloidPreview: render failed for "${note.lyric}"`, e);
                    }
                }
                if (run !== synthRunRef.current) return;

                renderedNotesRef.current.set(key, entry);
                setNoteStatus(task.trackIndex, task.noteIndex, entry === 'failed' ? 'failed' : 'ready');

                // If we're playing and this note is (over)due, let it join immediately
                if (isPlayingRef.current && !playStateRef.current?.buffering && entry !== 'failed' && entry !== 'rest') {
                    const st = playStateRef.current;
                    const ctx = audio.current();
                    if (st && ctx) {
                        const now = st.baseTime + (ctx.currentTime - st.ctxBase);
                        if (times && times.start >= now && times.start < now + 0.6 && trackEnabledRef.current[task.trackIndex]) {
                            scheduleNote(task.trackIndex, task.noteIndex, entry);
                        }
                    }
                }
            }

            await new Promise(resolve => setTimeout(resolve, 5));
        }
        if (run === synthRunRef.current) isSynthesizingRef.current = false;
    }, [setNoteStatus, scheduleNote, audio]);

    const startSynthesisLoop = useCallback((startPosMs: number, data: UfDataDocument, enabled: boolean[]) => {
        if (!data) return;

        const newQueue: { trackIndex: number; noteIndex: number; priority: number }[] = [];
        data.project.tracks.forEach((track, trackIdx) => {
            track.notes.forEach((_note, noteIdx) => {
                const times = noteTimesRef.current[trackIdx]?.[noteIdx];
                if (!times) return;
                const noteStartMs = times.start * 1000;
                let priority = 0;

                if (noteStartMs >= startPosMs) {
                    priority += 1000000 - (noteStartMs - startPosMs);
                } else {
                    priority += (noteStartMs);
                }

                if (enabled[trackIdx]) {
                    priority += 2000000;
                }

                newQueue.push({ trackIndex: trackIdx, noteIndex: noteIdx, priority });
            });
        });

        newQueue.sort((a, b) => b.priority - a.priority);
        synthesisQueueRef.current = newQueue;

        const run = synthRunRef.current;
        if (run && !isSynthesizingRef.current) {
            isSynthesizingRef.current = true;
            processSynthesisQueue(data, run);
        }
    }, [processSynthesisQueue]);

    const stopScheduledNotes = useCallback(() => {
        activeSourcesRef.current.forEach(item => { try { item.node.stop(); } catch { /* no-op */ } });
        activeSourcesRef.current = [];
    }, []);

    const stopTrackNotes = useCallback((trackIdx: number) => {
        const remaining: { trackIndex: number; node: AudioBufferSourceNode }[] = [];
        activeSourcesRef.current.forEach(item => {
            if (item.trackIndex === trackIdx) {
                try { item.node.stop(); } catch { /* no-op */ }
            } else {
                remaining.push(item);
            }
        });
        activeSourcesRef.current = remaining;
    }, []);

    const stopPlayback = useCallback(() => {
        setIsPlaying(false);
        setIsBuffering(false);
        isPlayingRef.current = false;
        playStateRef.current = null;
        if (transportTimerRef.current) {
            clearInterval(transportTimerRef.current);
            transportTimerRef.current = null;
        }
        stopScheduledNotes();
    }, [stopScheduledNotes]);

    // Declared after startSynthesisLoop and stopPlayback on purpose: this
    // effect calls both, and placing it above them left the call working
    // only because the effect awaits first. Reading a `const` before its
    // declaration is a hazard the next edit can turn into a crash.
    useEffect(() => {
        let cancelled = false;
        synthRunRef.current = {};
        const fail = (stage: 'file' | 'synth', e: unknown) => {
            console.error('VocaloidPreview Init Error', e);
            if (cancelled) return;
            setLoadError({ stage, message: e instanceof Error ? e.message : String(e) });
            setIsLoading(false);
        };
        const init = async () => {
            let data: UfDataDocument;
            try {
                const fetchUrl = buildContentUrl(fileUuid, shareToken);

                // We need to fetch the file blob first because UtaformatixService.getUfData expects a File object
                const res = await apiFetch(fetchUrl);
                const blob = await res.blob();
                const fileObj = new File([blob], filename);

                data = await UtaformatixService.getUfData(fileObj);
                if (cancelled) return;
                setUfData(data);
                const initialEnabled = new Array(data.project.tracks.length).fill(true);
                setTrackEnabled(initialEnabled);
                trackEnabledRef.current = initialEnabled;

                const initialProgress = data.project.tracks.map(tr => new Array<NoteStatus>(tr.notes.length).fill('pending'));
                synthesisProgressRef.current = initialProgress.map(row => [...row]);
                setSynthesisProgress(initialProgress);

                // Tempo-change aware tick -> seconds mapping
                const tempoMap = new TempoMap(data.project.tempos);
                tempoMapRef.current = tempoMap;
                noteTimesRef.current = data.project.tracks.map(track =>
                    track.notes.map(note => ({
                        start: tempoMap.tickToSec(note.tickOn),
                        end: tempoMap.tickToSec(note.tickOff),
                    }))
                );

                // Per note: the sustained vowel of the previous note's last mora,
                // so that elongation lyrics ("ー") continue it (chains included).
                prevVowelsRef.current = data.project.tracks.map(track => {
                    let lastVowel: string | null = null;
                    return track.notes.map(note => {
                        const context = lastVowel;
                        const { morae } = lyricToMorae(note.lyric, lastVowel);
                        if (morae.length > 0) {
                            lastVowel = moraVowelFallback(morae[morae.length - 1]);
                        }
                        return context;
                    });
                });

                let projectDuration = 0;
                let firstNoteTimeSec = Infinity;
                let minPitch = 127;
                let maxPitch = 0;
                let hasNotes = false;

                data.project.tracks.forEach((track, tIdx) => {
                    track.notes.forEach((note, nIdx) => {
                        hasNotes = true;
                        const times = noteTimesRef.current[tIdx][nIdx];
                        if (times.end > projectDuration) projectDuration = times.end;
                        if (times.start < firstNoteTimeSec) firstNoteTimeSec = times.start;
                        if (note.key < minPitch) minPitch = note.key;
                        if (note.key > maxPitch) maxPitch = note.key;
                    });
                });

                setDuration(projectDuration);

                if (hasNotes) {
                    const initialTime = Math.max(0, firstNoteTimeSec - 5);
                    setCurrentTime(initialTime);

                    // Apply initial scroll with a small delay to ensure DOM is ready
                    setTimeout(() => {
                        if (scrollRef.current && ghostRef.current) {
                            // Ensure ghost content is sized before scrolling
                            ghostRef.current.style.width = `${projectDuration * tickWidthRef.current * 1000}px`;
                            ghostRef.current.style.height = `${128 * keyHeightRef.current}px`;

                            const viewW = scrollRef.current.clientWidth || 800;
                            const viewH = scrollRef.current.clientHeight || 400;

                            // Vertical scroll: center the notes
                            const avgPitch = (minPitch + maxPitch) / 2;
                            const scrollY = (127 - avgPitch) * keyHeightRef.current - viewH / 2;
                            scrollRef.current.scrollTop = scrollY;
                            if (pianoRef.current) pianoRef.current.scrollTop = scrollY;

                            // Horizontal scroll: align playhead to 30% of view
                            const scrollX = Math.max(0, initialTime * tickWidthRef.current * 1000 - viewW * 0.3);
                            scrollRef.current.scrollLeft = scrollX;
                        }
                    }, 150);
                }

            } catch (e) {
                fail('file', e);
                return;
            }

            try {
                // Built per mount: they hold the context, which the previous
                // mount (StrictMode, or another file) has closed.
                const ctx = audio.acquire();
                if (!ctx || cancelled) return;
                const worldSynth = new WorldSynth(ctx);
                await worldSynth.init();
                if (cancelled) return;
                const voicebank = new Voicebank('/voice/rei', worldSynth);
                await voicebank.loadOtoFromUrl('/voice/rei/oto.ini');
                if (cancelled) return;
                worldSynthRef.current = worldSynth;
                voicebankRef.current = voicebank;
                trackPlayerRef.current = new TrackPlayer(voicebank, worldSynth);
            } catch (e) {
                fail('synth', e);
                return;
            }

            if (cancelled) return;
            setIsLoading(false);
            startSynthesisLoop(0, data, new Array(data.project.tracks.length).fill(true));
        };

        init();

        return () => {
            cancelled = true;
            stopPlayback();
            synthRunRef.current = null;
            isSynthesizingRef.current = false;
            synthesisQueueRef.current = [];
            renderedNotesRef.current = new Map();
            worldSynthRef.current = null;
            voicebankRef.current = null;
            trackPlayerRef.current = null;
        };
    }, [fileUuid, filename, shareToken, startSynthesisLoop, stopPlayback, audio]);

    const scheduleNotesFrom = useCallback((startTimeSec: number, data: UfDataDocument, enabled: boolean[], targetTrackIdx?: number) => {
        const ctx = audio.current();
        if (!ctx || !data || !playStateRef.current) return;

        data.project.tracks.forEach((track, tIdx) => {
            // If targetTrackIdx is specified, only schedule for that track.
            // Otherwise, schedule for all enabled tracks.
            if (targetTrackIdx !== undefined) {
                if (tIdx !== targetTrackIdx) return;
            } else {
                if (!enabled[tIdx]) return;
            }

            track.notes.forEach((_note, nIdx) => {
                const times = noteTimesRef.current[tIdx]?.[nIdx];
                if (!times || times.end <= startTimeSec) return;
                const entry = renderedNotesRef.current.get(`${tIdx}_${nIdx}`);
                if (!entry || entry === 'failed' || entry === 'rest') return;
                scheduleNote(tIdx, nIdx, entry);
            });
        });
    }, [scheduleNote, audio]);

    /** True when every enabled-track note starting within the window has been processed. */
    const isRangeReady = useCallback((fromSec: number, aheadSec: number, data: UfDataDocument) => {
        const enabled = trackEnabledRef.current;
        for (let tIdx = 0; tIdx < data.project.tracks.length; tIdx++) {
            if (!enabled[tIdx]) continue;
            const times = noteTimesRef.current[tIdx] || [];
            for (let nIdx = 0; nIdx < times.length; nIdx++) {
                const nt = times[nIdx];
                if (nt.start >= fromSec && nt.start < fromSec + aheadSec) {
                    if (!renderedNotesRef.current.has(`${tIdx}_${nIdx}`)) return false;
                }
            }
        }
        return true;
    }, []);

    const startPlayback = (startTimeInSeconds?: number) => {
        const ctx = audio.current();
        if (!ctx || !ufData) return;
        if (ctx.state === 'suspended') ctx.resume();

        setIsPlaying(true);
        isPlayingRef.current = true;
        const baseTime = startTimeInSeconds !== undefined ? startTimeInSeconds : currentTime;
        if (startTimeInSeconds !== undefined) setCurrentTime(startTimeInSeconds);

        stopScheduledNotes();
        playStateRef.current = { baseTime, ctxBase: ctx.currentTime + 0.05, buffering: false };
        scheduleNotesFrom(baseTime, ufData, trackEnabledRef.current);

        if (transportTimerRef.current) clearInterval(transportTimerRef.current);
        transportTimerRef.current = window.setInterval(() => {
            const st = playStateRef.current;
            const actx = audio.current();
            if (!st || !actx) return;
            const synthesisBusy = isSynthesizingRef.current || synthesisQueueRef.current.length > 0;

            if (st.buffering) {
                // Waiting for synthesis to catch up; resume once the next second is ready
                if (!synthesisBusy || isRangeReady(st.baseTime, 1.0, ufData)) {
                    st.buffering = false;
                    st.ctxBase = actx.currentTime + 0.05;
                    setIsBuffering(false);
                    scheduleNotesFrom(st.baseTime, ufData, trackEnabledRef.current);
                }
                return;
            }

            const newTime = st.baseTime + (actx.currentTime - st.ctxBase);
            setCurrentTime(newTime);

            // If upcoming notes are not synthesized yet, pause and auto-resume
            // instead of stopping playback entirely.
            if (synthesisBusy && !isRangeReady(newTime, 0.5, ufData)) {
                st.baseTime = newTime;
                st.buffering = true;
                setIsBuffering(true);
                stopScheduledNotes();
                return;
            }

            if (newTime >= duration) {
                stopPlayback();
                setCurrentTime(0);
            }
        }, 33);
    };

    // Zoom Controls (Wheel)
    useEffect(() => {
        const piano = pianoRef.current;
        const scroll = scrollRef.current;

        const handlePianoWheel = (e: WheelEvent) => {
            if (e.ctrlKey || e.metaKey) {
                e.preventDefault();
                const delta = e.deltaY < 0 ? 1.1 : 0.9;
                setKeyHeight(prev => {
                    const nw = Math.max(6, Math.min(60, prev * delta));
                    keyHeightRef.current = nw;

                    // Maintain cursor world position
                    if (pianoRef.current) {
                        const rect = pianoRef.current.getBoundingClientRect();
                        const pointerY = e.clientY - rect.top;
                        const scrollY = pianoRef.current.scrollTop;
                        const targetY = (scrollY + pointerY) / prev;

                        setTimeout(() => {
                            if (pianoRef.current) pianoRef.current.scrollTop = targetY * nw - pointerY;
                            if (scrollRef.current) scrollRef.current.scrollTop = targetY * nw - pointerY;
                        }, 0);
                    }
                    return nw;
                });
            }
        };

        const handleScrollWheel = (e: WheelEvent) => {
            if (e.ctrlKey || e.metaKey) {
                e.preventDefault();
                const delta = e.deltaY < 0 ? 1.1 : 0.9;

                const prevWidth = tickWidthRef.current;
                const nw = Math.max(0.01, Math.min(5, prevWidth * delta));
                setTickWidth(nw);
                tickWidthRef.current = nw;

                // Maintain cursor world position
                if (scrollRef.current) {
                    const rect = scrollRef.current.getBoundingClientRect();
                    const pointerX = e.clientX - rect.left;
                    const scrollX = scrollRef.current.scrollLeft;
                    const targetTick = (scrollX + pointerX) / prevWidth;

                    setTimeout(() => {
                        if (scrollRef.current) {
                            scrollRef.current.scrollLeft = targetTick * nw - pointerX;
                        }
                    }, 0);
                }
            }
        };

        if (piano) piano.addEventListener('wheel', handlePianoWheel, { passive: false });
        if (scroll) scroll.addEventListener('wheel', handleScrollWheel, { passive: false });

        return () => {
            if (piano) piano.removeEventListener('wheel', handlePianoWheel);
            if (scroll) scroll.removeEventListener('wheel', handleScrollWheel);
        };
    }, [isLoading]); // Re-attach when loading finishes and refs are populated

    const handleSeek = (newValue: number) => {
        const wasPlaying = isPlaying;
        stopPlayback();
        if (wasPlaying) {
            startPlayback(newValue);
        } else {
            setCurrentTime(newValue);
        }
        if (ufData) startSynthesisLoop(newValue * 1000, ufData, trackEnabledRef.current);
    };

    const pianoKeys = React.useMemo(() => {
        const notes = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
        return Array.from({ length: 128 }, (_, i) => {
            const pitch = 127 - i;
            return {
                pitch,
                label: `${notes[pitch % 12]}${Math.floor(pitch / 12) - 1}`,
                black: notes[pitch % 12].includes('#'),
            };
        });
    }, []);

    // Canvas Drawing Logic (Visualizing Piano Roll)
    // Draws when something it shows changes: the state in the deps below (the
    // playhead moves through `currentTime` while playing, a note's colour
    // through `synthesisProgress`), a scroll, or a resize. It used to redraw
    // every frame, paused or not, for as long as the preview was open (PA-265).
    useEffect(() => {
        if (!canvasRef.current || !ufData || !scrollRef.current) return;
        const canvas = canvasRef.current;
        const scroll = scrollRef.current;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        let rafHandle = 0;
        const draw = () => {
            rafHandle = 0;
            const dpr = window.devicePixelRatio || 1;
            const rect = scroll.getBoundingClientRect();
            const W = Math.round(rect.width);
            const H = Math.round(rect.height);

            if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
                canvas.width = Math.round(W * dpr);
                canvas.height = Math.round(H * dpr);
                canvas.style.width = `${W}px`;
                canvas.style.height = `${H}px`;
            }

            const sx = scroll.scrollLeft;
            const sy = scroll.scrollTop;

            ctx.save();
            ctx.scale(dpr, dpr);
            ctx.clearRect(0, 0, W, H);

            const TICK_WIDTH = tickWidthRef.current;
            const KEY_HEIGHT = keyHeightRef.current;
            const pxPerSec = TICK_WIDTH * 1000;

            const align = (v: number) => Math.round(v * dpr) / dpr;

            // Everything painted from here down is drawing data on a fixed
            // `--media-ground` floor: the octave grid, each track's hue, the
            // lyric ink, the cyan pitch bend curve and the red playhead. They
            // are light-on-dark in both themes on purpose, and a canvas cannot
            // read a custom property anyway.
            // Draw Grid (viewport culled)
            ctx.strokeStyle = 'rgba(255,255,255,0.06)';
            ctx.lineWidth = 1 / dpr;
            const kStart = Math.floor(sy / KEY_HEIGHT);
            const kEnd = Math.min(127, Math.ceil((sy + H) / KEY_HEIGHT));
            for (let k = kStart; k <= kEnd; k++) {
                const y = align(k * KEY_HEIGHT - sy);
                ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
            }

            // Draw Notes (viewport culled)
            ufData.project.tracks.forEach((track, tIdx) => {
                const isSelected = tIdx === selectedTrackIndex;
                if (!isSelected && !trackEnabled[tIdx]) return;

                const baseColor = `hsla(${(tIdx * 137) % 360}, 70%, 60%, 0.85)`;
                const trackAlpha = isSelected ? (trackEnabled[tIdx] ? 1.0 : 0.3) : 0.2;
                const statuses = synthesisProgressRef.current[tIdx] || [];
                const times = noteTimesRef.current[tIdx] || [];

                track.notes.forEach((note, nIdx) => {
                    const nt = times[nIdx];
                    if (!nt) return;
                    const x = nt.start * pxPerSec;
                    const w = (nt.end - nt.start) * pxPerSec;
                    const y = (127 - note.key) * KEY_HEIGHT;

                    if (x + w < sx || x > sx + W || y + KEY_HEIGHT < sy || y > sy + H) return;

                    const dx = align(x - sx);
                    const dy = align(y - sy);
                    const dw = Math.max(1, align(w));

                    const status = statuses[nIdx];
                    if (status === 'failed') {
                        ctx.fillStyle = 'hsla(0, 75%, 55%, 0.7)';
                        ctx.globalAlpha = trackAlpha;
                    } else {
                        ctx.fillStyle = baseColor;
                        ctx.globalAlpha = trackAlpha * (status === 'ready' ? 1.0 : 0.4);
                    }

                    ctx.fillRect(dx, dy + 1, dw, KEY_HEIGHT - 2);

                    if (isSelected && KEY_HEIGHT > 12) {
                        ctx.fillStyle = 'rgba(255,255,255,0.95)';
                        ctx.globalAlpha = trackAlpha;
                        ctx.font = `bold ${Math.min(10, KEY_HEIGHT - 4)}px sans-serif`;
                        ctx.fillText(note.lyric, dx + 4, dy + KEY_HEIGHT - 4);
                    }
                });
            });
            ctx.globalAlpha = 1.0;

            const selectedTrack = ufData.project.tracks[selectedTrackIndex];
            const tempoMap = tempoMapRef.current;
            if (selectedTrack && selectedTrack.pitch && trackEnabled[selectedTrackIndex] && tempoMap) {
                ctx.strokeStyle = '#00ffff';
                ctx.lineWidth = 1;
                ctx.beginPath();
                let started = false;
                selectedTrack.pitch.ticks.forEach((tick, i) => {
                    const x = tempoMap.tickToSec(tick) * pxPerSec;
                    if (x < sx - 50 || x > sx + W + 50) {
                        if (started) { ctx.stroke(); started = false; ctx.beginPath(); }
                        return;
                    }

                    const val = selectedTrack.pitch!.values[i];
                    const noteKey = selectedTrack.notes.find(n => n.tickOn <= tick && n.tickOff >= tick)?.key || 60;
                    const y = (127 - noteKey) * KEY_HEIGHT + KEY_HEIGHT / 2 - (val / 100) * KEY_HEIGHT;

                    if (!started) { ctx.moveTo(align(x - sx), align(y - sy)); started = true; }
                    else ctx.lineTo(align(x - sx), align(y - sy));
                });
                if (started) ctx.stroke();
            }

            const playheadX = align(currentTime * pxPerSec - sx);
            if (playheadX >= 0 && playheadX <= W) {
                ctx.strokeStyle = '#ff3333';
                ctx.lineWidth = 2;
                ctx.beginPath(); ctx.moveTo(playheadX, 0); ctx.lineTo(playheadX, H); ctx.stroke();
            }

            ctx.restore();

            if (isPlaying && autoScrollRef.current) {
                const phxGlobal = currentTime * tickWidthRef.current * 1000;

                // Only auto-scroll if the playhead is currently inside or just to the right of the visible screen bounds
                if (phxGlobal >= sx && phxGlobal <= sx + W + 10) {
                    if (phxGlobal > sx + W * 0.3) {
                        // Keep the playhead at exactly the 30% mark of the screen
                        scroll.scrollLeft = phxGlobal - W * 0.3;
                    }
                }
            }

        };

        // One frame for any number of requests in between.
        const requestDraw = () => {
            if (!rafHandle) rafHandle = requestAnimationFrame(draw);
        };
        requestDraw();
        scroll.addEventListener('scroll', requestDraw, { passive: true });
        const resize = new ResizeObserver(requestDraw);
        resize.observe(scroll);
        return () => {
            cancelAnimationFrame(rafHandle);
            scroll.removeEventListener('scroll', requestDraw);
            resize.disconnect();
        };
    }, [ufData, currentTime, duration, trackEnabled, selectedTrackIndex, isPlaying, tickWidth, keyHeight, isLoading, synthesisProgress]);

    const handlePianoRollMouseDown = (e: React.MouseEvent) => {
        if (!scrollRef.current || !ufData) return;
        const rect = scrollRef.current.getBoundingClientRect();

        // Temporarily disable auto-scroll while interacting with the piano roll or scrollbar
        autoScrollRef.current = false;

        // Check if the user clicked the scrollbar itself instead of the piano roll
        if (
            e.clientX - rect.left >= scrollRef.current.clientWidth ||
            e.clientY - rect.top >= scrollRef.current.clientHeight
        ) {
            return;
        }

        const x = e.clientX - rect.left + scrollRef.current.scrollLeft;
        const targetSec = x / (tickWidthRef.current * 1000);

        handleSeek(Math.max(0, Math.min(duration, targetSec)));
    };

    if (isLoading) {
        return (
            <div className="status-pane status-pane--filled status-pane--stacked">
                <div className="animate-spin" style={{ width: 40, height: 40, border: '4px solid var(--surface-active)', borderTopColor: 'var(--accent-primary)', borderRadius: '50%' }} />
                <p style={{ marginTop: 'var(--space-6)' }}>{t('preview.audio.vocaloidLoading')}</p>
            </div>
        );
    }

    if (!ufData) {
        return (
            <StatusPane tone="error">
                {t('preview.audio.vocaloidFileError', { message: loadError?.message ?? '' })}
            </StatusPane>
        );
    }

    const synthError = loadError?.stage === 'synth' ? loadError.message : null;

    return (
        <div className="vw-shell" style={{
            fontFamily: 'sans-serif', borderRadius: 'var(--radius-3)', border: '1px solid var(--border-color)'
        }}>
            {/* Toolbar */}
            <div className="vw-bar">
                <button
                    onClick={isPlaying ? stopPlayback : () => startPlayback()}
                    className="ui-icon-button"
                    disabled={synthError !== null}
                >
                    {isPlaying ? <Pause size={20} /> : <Play size={20} fill="currentColor" />}
                </button>
                {synthError !== null && (
                    <div className="vw-bar-note" style={{ color: 'var(--danger)' }} title={synthError}>
                        {t('preview.audio.vocaloidSynthError')}
                    </div>
                )}
                {isBuffering && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', color: 'var(--warning)', fontSize: 'var(--text-2)', fontWeight: 'var(--weight-bold)' }}>
                        <Loader2 size={14} className="animate-spin" />
                        {t('preview.audio.synthesizing')}
                    </div>
                )}
                <div style={{ flexGrow: 1 }} />
                <div style={{ fontSize: 'var(--text-2)', fontFamily: 'var(--font-mono)', minWidth: 100, color: 'var(--accent-primary)', fontWeight: 'var(--weight-bold)' }}>
                    {formatMediaTime(currentTime)} / {formatMediaTime(duration)}
                </div>
            </div>

            {/* Main Area */}
            <div style={{ flexGrow: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                {/* Tracks Pane Header */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', padding: 'var(--space-2) var(--space-4)' }}>
                    <Music size={14} color="var(--accent-primary)" />
                    <span style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-bold)', color: 'var(--text-primary)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>{t('preview.audio.tracks')}</span>
                </div>
                <div style={{
                    height: '180px', overflowY: 'auto', borderBottom: '2px solid var(--border-color)',
                    padding: 'var(--space-4)', background: 'var(--bar-sunken)'
                }} className="scrollbar-hidden">
                    {/* Pre-existing: `times` below reads noteTimesRef during render.
                        The synthesis loop fills that ref and also sets the note-status
                        state this list re-renders on, so it works — but the times
                        belong in state. Flagged rather than silently reshaped. */}
                    {/* eslint-disable-next-line react-hooks/refs */}
                    {ufData?.project.tracks.map((track, idx) => (
                        <div
                            key={idx}
                            onClick={() => setSelectedTrackIndex(idx)}
                            // `.vw-row` owns the resting fill, the selected fill
                            // and - new here - the hover: the hand-written row had
                            // none, because every one of its colours was inline.
                            className={`vw-row${selectedTrackIndex === idx ? ' is-active' : ''}`}
                            style={{
                                marginBottom: 'var(--space-3)', height: 44,
                                borderRadius: 'var(--radius-2)', padding: '0 var(--space-5)', position: 'relative'
                            }}
                        >
                            <button
                                onClick={(e) => {
                                    e.stopPropagation();
                                    const next = [...trackEnabled];
                                    const isNowEnabled = !next[idx];
                                    next[idx] = isNowEnabled;
                                    setTrackEnabled(next);
                                    trackEnabledRef.current = next;

                                    if (ufData) {
                                        startSynthesisLoop(currentTime * 1000, ufData, next);
                                        if (isPlaying && playStateRef.current) {
                                            if (isNowEnabled) {
                                                const st = playStateRef.current;
                                                const actx = audio.current()!;
                                                const now = st.buffering ? st.baseTime : st.baseTime + (actx.currentTime - st.ctxBase);
                                                scheduleNotesFrom(now, ufData, next, idx);
                                            } else {
                                                stopTrackNotes(idx);
                                            }
                                        }
                                    }
                                }}
                                // Not `.ui-icon-button`: the colour here reports
                                // whether the track is in play, and an inline
                                // colour would outrank that class's hover.
                                style={{ background: 'none', border: 'none', color: trackEnabled[idx] ? 'var(--accent-primary)' : 'var(--text-muted)', cursor: 'pointer', padding: 0 }}
                            >
                                {trackEnabled[idx] ? <CheckCircle2 size={18} /> : <Circle size={18} />}
                            </button>

                            <div style={{ display: 'flex', flexDirection: 'column', width: 120 }}>
                                <span className="ui-text-ellipsis" style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-bold)' }}>{track.name}</span>
                                <span style={{ fontSize: 'var(--text-1)', opacity: 0.5 }}>{t('preview.audio.noteCount', { count: track.notes.length })}</span>
                            </div>

                            {/* Clip Preview */}
                            {/* A miniature stage: the clip canvas draws the track's
                                own notes on it, so the ground and the frame come
                                from the media family and stay put in both themes. */}
                            <div style={{
                                flexGrow: 1, height: '32px', background: 'var(--media-ground)',
                                borderRadius: 'var(--radius-1)', overflow: 'hidden', position: 'relative',
                                border: '1px solid var(--on-media-border)'
                            }}>
                                <TrackClipPreview
                                    notes={track.notes}
                                    times={noteTimesRef.current[idx] || []}
                                    color={`hsla(${(idx * 137) % 360}, 70%, 60%, 1)`}
                                    currentTime={currentTime}
                                    duration={duration}
                                    statuses={synthesisProgress[idx] || []}
                                    onSeek={handleSeek}
                                />
                            </div>
                        </div>
                    ))}
                </div>

                {/* Piano Roll Area */}
                <div style={{ flex: 1, display: 'flex', overflow: 'hidden', position: 'relative' }}>
                    {/* Piano Keys Sidebar.

                        Left as literals on purpose: this column is a drawing of a
                        keyboard, and a keyboard's keys are white and black in any
                        room. It is furniture of the roll beside it, not chrome, so
                        it does not follow the theme - the same judgement as the
                        note colours the canvas paints. */}
                    <div
                        ref={pianoRef}
                        className="scrollbar-hidden"
                        style={{
                            width: 50, flexShrink: 0, background: '#151520',
                            borderRight: '1px solid #000', overflowY: 'auto'
                        }}
                        onScroll={(e) => {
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
                    </div>

                    {/* Scrollable Viewport. `--media-ground` for the same reason
                        the video stage uses it: the notes and the playhead drawn
                        over it are the file speaking, so the floor they are judged
                        against is a constant. */}
                    <div style={{ flex: 1, position: 'relative', background: 'var(--media-ground)', overflow: 'hidden' }}>
                        <div
                            ref={scrollRef}
                            className="vw-scroll"
                            style={{ position: 'absolute', inset: 0, overflow: 'auto' }}
                            onScroll={() => {
                                if (pianoRef.current && scrollRef.current) {
                                    pianoRef.current.scrollTop = scrollRef.current.scrollTop;
                                }
                            }}
                            onMouseDown={handlePianoRollMouseDown}
                            onMouseUp={() => { setTimeout(() => { autoScrollRef.current = true; }, 500); }}
                        >
                            <div ref={ghostRef} style={{
                                width: `${duration * tickWidth * 1000}px`,
                                height: `${128 * keyHeight}px`,
                                pointerEvents: 'none'
                            }} />
                        </div>
                        <canvas
                            ref={canvasRef}
                            style={{
                                position: 'absolute', inset: 0, width: '100%', height: '100%',
                                pointerEvents: 'none', zIndex: 1
                            }}
                        />
                    </div>
                </div>
            </div>

        </div>
    );
};

export default VocaloidPreview;
