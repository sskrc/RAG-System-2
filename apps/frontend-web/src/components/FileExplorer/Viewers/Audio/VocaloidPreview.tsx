import * as React from 'react';
import { useEffect, useRef, useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { UtaformatixService } from '../../../../services/UtaformatixService';
import type { UfDataDocument } from '../../../../lib/utaformatix-core/UtaformatixProcessor';
import { WorldSynth } from '../../../../lib/webutau/WorldSynth';
import { Voicebank } from '../../../../lib/webutau/Voicebank';
import { TrackPlayer } from '../../../../lib/webutau/TrackPlayer';
import { Play, Pause, CheckCircle2, Circle, Music } from 'lucide-react';
import { formatMediaTime } from '../../../../utils/fileUtils';

interface VocaloidPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
}

const TICKS_PER_SECOND = 480;

const TrackClipPreview: React.FC<{
    notes: any[];
    totalTicks: number;
    color: string;
    currentTime: number;
    duration: number;
    renderedStatus: boolean[]; // true = ready (success or skip), false = pending
    onSeek?: (time: number) => void;
}> = ({ notes, totalTicks, color, currentTime, duration, renderedStatus, onSeek }) => {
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

            ctx.fillStyle = color;
            ctx.globalAlpha = 0.8;

            if (totalTicks <= 0) return;
            const pixelsPerTick = W / totalTicks;
            const align = (v: number) => Math.round(v * dpr) / dpr;

            notes.forEach((note, idx) => {
                const x = note.tickOn * pixelsPerTick;
                const w = Math.max(0.7, (note.tickOff - note.tickOn) * pixelsPerTick);
                const y = H - ((note.key - 24) / (96 - 24)) * H;

                const isReady = renderedStatus[idx];
                ctx.globalAlpha = isReady ? 0.9 : 0.2;
                ctx.fillRect(align(x), align(y), Math.max(1 / dpr, align(w)), 2.5);
            });

            // Draw Playhead
            if (duration > 0) {
                const playheadX = (currentTime / duration) * W;
                ctx.fillStyle = '#ff3333';
                ctx.globalAlpha = 1.0;
                ctx.fillRect(align(playheadX) - 0.5, 0, 1.5, H);
            }

            ctx.restore();
        };

        const ro = new ResizeObserver(() => update());
        ro.observe(canvas);
        update();
        return () => ro.disconnect();
    }, [notes, totalTicks, color, currentTime, duration, renderedStatus]);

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
    const [isPlaying, setIsPlaying] = useState(false);
    const [currentTime, setCurrentTime] = useState(0);
    const [duration, setDuration] = useState(0);
    const [trackEnabled, setTrackEnabled] = useState<boolean[]>([]);
    const [selectedTrackIndex, setSelectedTrackIndex] = useState<number>(0);
    const [synthesisProgress, setSynthesisProgress] = useState<boolean[][]>([]); // Per track, per note status
    const [keyHeight, setKeyHeight] = useState(14);
    const [tickWidth, setTickWidth] = useState(0.15);

    const audioCtxRef = useRef<AudioContext | null>(null);
    const worldSynthRef = useRef<WorldSynth | null>(null);
    const voicebankRef = useRef<Voicebank | null>(null);
    const trackPlayersRef = useRef<TrackPlayer[]>([]);
    const renderedNotesRef = useRef<Map<string, AudioBuffer | 'failed'>>(new Map());
    const activeSourcesRef = useRef<{ trackIndex: number; node: AudioBufferSourceNode }[]>([]);
    const isPlayingRef = useRef(false);
    const trackEnabledRef = useRef<boolean[]>([]);
    const transportTimerRef = useRef<number | null>(null);
    const synthesisQueueRef = useRef<{ trackIndex: number; noteIndex: number; priority: number }[]>([]);
    const isSynthesizingRef = useRef(false);
    const autoScrollRef = useRef(true);
    const keyHeightRef = useRef(14);
    const tickWidthRef = useRef(0.15);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const scrollRef = useRef<HTMLDivElement>(null);
    const pianoRef = useRef<HTMLDivElement>(null);
    const ghostRef = useRef<HTMLDivElement>(null);

    // Initialization
    useEffect(() => {
        const init = async () => {
            try {
                // Determine fetch URL based on share mode
                let fetchUrl = `/api/fs/files/${fileUuid}`;
                if (shareToken) {
                    fetchUrl = `/api/v1/public/shares/${shareToken}/content`;
                    const uuid = fileUuid?.trim();
                    if (uuid) fetchUrl += `?uuid=${encodeURIComponent(uuid)}`;
                }

                // We need to fetch the file blob first because UtaformatixService.getUfData expects a File object
                const res = await fetch(fetchUrl);
                if (!res.ok) throw new Error("Failed to fetch file");
                const blob = await res.blob();
                const fileObj = new File([blob], filename);

                const data = await UtaformatixService.getUfData(fileObj);
                setUfData(data);
                const initialEnabled = new Array(data.project.tracks.length).fill(true);
                setTrackEnabled(initialEnabled);
                trackEnabledRef.current = initialEnabled;
                setSynthesisProgress(data.project.tracks.map(t => new Array(t.notes.length).fill(false)));

                // Calculate project duration and range locally for reliable initial focus
                const bpm = data.project.tempos[0]?.bpm || 120;
                let maxTick = 0;
                let firstNoteTimeSec = Infinity;
                let minPitch = 127;
                let maxPitch = 0;
                let hasNotes = false;

                data.project.tracks.forEach(track => {
                    track.notes.forEach(note => {
                        hasNotes = true;
                        if (note.tickOff > maxTick) maxTick = note.tickOff;
                        const startSec = (note.tickOn / TICKS_PER_SECOND) * (60 / bpm);
                        if (startSec < firstNoteTimeSec) firstNoteTimeSec = startSec;
                        if (note.key < minPitch) minPitch = note.key;
                        if (note.key > maxPitch) maxPitch = note.key;
                    });
                });

                const projectDuration = (maxTick / TICKS_PER_SECOND) * (60 / bpm);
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

                if (!audioCtxRef.current) {
                    audioCtxRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
                }

                if (!worldSynthRef.current) {
                    worldSynthRef.current = new WorldSynth(audioCtxRef.current!);
                    await worldSynthRef.current.init();
                }

                if (!voicebankRef.current) {
                    voicebankRef.current = new Voicebank('/voice/ami', worldSynthRef.current!);
                    await voicebankRef.current.loadOtoFromUrl('/voice/ami/oto.ini');
                }

                trackPlayersRef.current = data.project.tracks.map(() =>
                    new TrackPlayer(voicebankRef.current!, worldSynthRef.current!)
                );


                setIsLoading(false);
                startSynthesisLoop(0, data, new Array(data.project.tracks.length).fill(true));
            } catch (e) {
                console.error("VocaloidPreview Init Error", e);
                setIsLoading(false);
            }
        };

        init();

        return () => {
            stopPlayback();
            isSynthesizingRef.current = false;
        };
    }, [fileUuid, filename]);

    useEffect(() => {
        trackEnabledRef.current = trackEnabled;
    }, [trackEnabled]);

    const startSynthesisLoop = useCallback((startPosMs: number, data: UfDataDocument, enabled: boolean[]) => {
        if (!data) return;

        const newQueue: { trackIndex: number; noteIndex: number; priority: number }[] = [];
        data.project.tracks.forEach((track, trackIdx) => {
            track.notes.forEach((note, noteIdx) => {
                const bpm = data.project.tempos[0]?.bpm || 120;
                const noteStartMs = (note.tickOn / TICKS_PER_SECOND) * (60 / bpm) * 1000;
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

        if (!isSynthesizingRef.current) {
            isSynthesizingRef.current = true;
            processSynthesisQueue(data);
        }
    }, []);

    const processSynthesisQueue = async (data: UfDataDocument) => {
        if (!isSynthesizingRef.current || synthesisQueueRef.current.length === 0) {
            isSynthesizingRef.current = false;
            return;
        }

        const task = synthesisQueueRef.current.shift()!;
        const key = `${task.trackIndex}_${task.noteIndex}`;

        if (!renderedNotesRef.current.has(key)) {
            const track = data.project.tracks[task.trackIndex];
            const note = track.notes[task.noteIndex];
            const player = trackPlayersRef.current[task.trackIndex];
            const bpm = data.project.tempos[0]?.bpm || 120;

            const buffer = await player.renderNote({
                lyric: note.lyric,
                note: note.key,
                lengthMs: (note.tickOff - note.tickOn) / TICKS_PER_SECOND * (60 / bpm) * 1000
            });

            if (buffer) {
                renderedNotesRef.current.set(key, buffer);
            } else {
                // If lyric not found or other rendering error, mark as "skipped" so we don't retry forever.
                // We use a special value in the ref map (null works if matched correctly, or just check .has)
                // For now, any entry in the map means "we tried to process this".
                // But we only want to play if it's an AudioBuffer.
                renderedNotesRef.current.set(key, 'failed');
            }

            setSynthesisProgress(prev => {
                const next = [...prev];
                const trackStatus = [...next[task.trackIndex]];
                trackStatus[task.noteIndex] = true;
                next[task.trackIndex] = trackStatus;
                return next;
            });
        }

        setTimeout(() => processSynthesisQueue(data), 10);
    };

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
        isPlayingRef.current = false;
        if (transportTimerRef.current) {
            clearInterval(transportTimerRef.current);
            transportTimerRef.current = null;
        }
        stopScheduledNotes();
    }, [stopScheduledNotes]);

    const scheduleNotesFrom = useCallback((startTimeSec: number, data: UfDataDocument, enabled: boolean[], targetTrackIdx?: number) => {
        if (!audioCtxRef.current || !data) return;

        const bpm = data.project.tempos[0]?.bpm || 120;
        const ctxStart = audioCtxRef.current.currentTime;

        data.project.tracks.forEach((track, tIdx) => {
            // If targetTrackIdx is specified, only schedule for that track.
            // Otherwise, schedule for all enabled tracks.
            if (targetTrackIdx !== undefined) {
                if (tIdx !== targetTrackIdx) return;
            } else {
                if (!enabled[tIdx]) return;
            }

            track.notes.forEach((note, nIdx) => {
                const noteStartSec = (note.tickOn / TICKS_PER_SECOND) * (60 / bpm);
                if (noteStartSec >= startTimeSec) {
                    const buffer = renderedNotesRef.current.get(`${tIdx}_${nIdx}`);
                    if (buffer && buffer !== 'failed') {
                        const source = audioCtxRef.current!.createBufferSource();
                        source.buffer = buffer;
                        source.connect(audioCtxRef.current!.destination);
                        source.start(ctxStart + (noteStartSec - startTimeSec));
                        activeSourcesRef.current.push({ trackIndex: tIdx, node: source });
                    }
                }
            });
        });
    }, []);

    const startPlayback = (startTimeInSeconds?: number) => {
        if (!audioCtxRef.current || !ufData) return;
        if (audioCtxRef.current.state === 'suspended') audioCtxRef.current.resume();

        setIsPlaying(true);
        isPlayingRef.current = true;
        const startTimestamp = Date.now();
        const baseTime = startTimeInSeconds !== undefined ? startTimeInSeconds : currentTime;

        if (startTimeInSeconds !== undefined) setCurrentTime(startTimeInSeconds);

        stopScheduledNotes();
        scheduleNotesFrom(baseTime, ufData, trackEnabled);

        if (transportTimerRef.current) clearInterval(transportTimerRef.current);
        transportTimerRef.current = window.setInterval(() => {
            const now = Date.now();
            const delta = (now - startTimestamp) / 1000;
            const newTime = baseTime + delta;
            setCurrentTime(newTime);

            // Buffer check
            const nextCheckTimeMs = (newTime + 0.5) * 1000;
            let canContinue = true;

            // If synthesis queue is finished, don't stop playback even if some notes failed.
            // Also prevents stopping due to stale state or race conditions if we know we tried everything.
            const stillBusy = isSynthesizingRef.current || synthesisQueueRef.current.length > 0;

            if (stillBusy) {
                const bpm = ufData.project.tempos[0]?.bpm || 120;
                const enabled = trackEnabledRef.current;
                ufData.project.tracks.forEach((t, tIdx) => {
                    if (!enabled[tIdx]) return;
                    t.notes.forEach((n, nIdx) => {
                        const startMs = (n.tickOn / TICKS_PER_SECOND) * (60 / bpm) * 1000;
                        if (startMs > newTime * 1000 && startMs < nextCheckTimeMs) {
                            if (!renderedNotesRef.current.has(`${tIdx}_${nIdx}`)) canContinue = false;
                        }
                    });
                });
            }

            if (!canContinue) stopPlayback();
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
        if (ufData) startSynthesisLoop(newValue * 1000, ufData, trackEnabled);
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
    useEffect(() => {
        if (!canvasRef.current || !ufData || !scrollRef.current) return;
        const canvas = canvasRef.current;
        const scroll = scrollRef.current;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        const draw = () => {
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
            const bpm = ufData.project.tempos[0]?.bpm || 120;

            const align = (v: number) => Math.round(v * dpr) / dpr;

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

                ctx.globalAlpha = isSelected ? (trackEnabled[tIdx] ? 1.0 : 0.3) : 0.2;
                ctx.fillStyle = `hsla(${(tIdx * 137) % 360}, 70%, 60%, 0.85)`;
                const pixelsPerTick = (TICK_WIDTH * 1000) / (TICKS_PER_SECOND * (bpm / 60));

                track.notes.forEach((note) => {
                    const x = note.tickOn * pixelsPerTick;
                    const w = (note.tickOff - note.tickOn) * pixelsPerTick;
                    const y = (127 - note.key) * KEY_HEIGHT;

                    if (x + w < sx || x > sx + W || y + KEY_HEIGHT < sy || y > sy + H) return;

                    const dx = align(x - sx);
                    const dy = align(y - sy);
                    const dw = Math.max(1, align(w));

                    ctx.fillRect(dx, dy + 1, dw, KEY_HEIGHT - 2);

                    if (isSelected && KEY_HEIGHT > 12) {
                        ctx.fillStyle = 'rgba(255,255,255,0.95)';
                        ctx.font = `bold ${Math.min(10, KEY_HEIGHT - 4)}px sans-serif`;
                        ctx.fillText(note.lyric, dx + 4, dy + KEY_HEIGHT - 4);
                        ctx.fillStyle = `hsla(${(tIdx * 137) % 360}, 70%, 60%, 0.85)`;
                    }
                });
            });
            ctx.globalAlpha = 1.0;

            const selectedTrack = ufData.project.tracks[selectedTrackIndex];
            if (selectedTrack && selectedTrack.pitch && trackEnabled[selectedTrackIndex]) {
                const pixelsPerTick = (TICK_WIDTH * 1000) / (TICKS_PER_SECOND * (bpm / 60));
                ctx.strokeStyle = '#00ffff';
                ctx.lineWidth = 1;
                ctx.beginPath();
                let started = false;
                selectedTrack.pitch.ticks.forEach((tick, i) => {
                    const x = tick * pixelsPerTick;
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

            const playheadX = align(currentTime * TICK_WIDTH * 1000 - sx);
            if (playheadX >= 0 && playheadX <= W) {
                ctx.strokeStyle = '#ff3333';
                ctx.lineWidth = 2;
                ctx.beginPath(); ctx.moveTo(playheadX, 0); ctx.lineTo(playheadX, H); ctx.stroke();
            }

            ctx.restore();

            if (isPlaying && autoScrollRef.current) {
                const TICK_WIDTH = tickWidthRef.current;
                const phxGlobal = currentTime * TICK_WIDTH * 1000;

                // Only auto-scroll if the playhead is currently inside or just to the right of the visible screen bounds
                if (phxGlobal >= sx && phxGlobal <= sx + W + 10) {
                    if (phxGlobal > sx + W * 0.3) {
                        // Keep the playhead at exactly the 30% mark of the screen
                        scroll.scrollLeft = phxGlobal - W * 0.3;
                    }
                }
            }

            rafHandle = requestAnimationFrame(draw);
        };

        let rafHandle = requestAnimationFrame(draw);
        return () => cancelAnimationFrame(rafHandle);
    }, [ufData, currentTime, duration, trackEnabled, selectedTrackIndex, isPlaying, tickWidth, keyHeight, isLoading]);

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

        const bpm = ufData.project.tempos[0]?.bpm || 120;
        const totalTicks = duration * TICKS_PER_SECOND * (bpm / 60);
        const pixelsPerTick = (duration * tickWidthRef.current * 1000) / totalTicks;

        const targetTick = x / pixelsPerTick;
        const targetSec = (targetTick / TICKS_PER_SECOND) * (60 / bpm);

        handleSeek(Math.max(0, Math.min(duration, targetSec)));
    };

    if (isLoading) {
        return (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', color: '#ccc' }}>
                <div className="spinner" style={{ width: 40, height: 40, border: '4px solid #333', borderTopColor: '#6366f1', borderRadius: '50%', animation: 'spin 1s linear infinite' }} />
                <p style={{ marginTop: 16 }}>{t('preview.audio.vocaloidLoading')}</p>
                <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
            </div>
        );
    }

    return (
        <div style={{
            display: 'flex', flexDirection: 'column', height: '100%',
            backgroundColor: '#0d0d14', color: 'white', overflow: 'hidden',
            fontFamily: 'sans-serif', borderRadius: '12px', border: '1px solid rgba(255,255,255,0.08)'
        }}>
            {/* Toolbar */}
            <div style={{
                padding: '8px 16px', borderBottom: '1px solid #333',
                display: 'flex', alignItems: 'center', gap: 16, background: '#1a1a24'
            }}>
                <button onClick={isPlaying ? stopPlayback : () => startPlayback()} style={{ background: 'none', border: 'none', color: 'white', cursor: 'pointer', padding: 4 }}>
                    {isPlaying ? <Pause size={20} /> : <Play size={20} fill="white" />}
                </button>
                <div style={{ flexGrow: 1 }} />
                <div style={{ fontSize: '12px', fontFamily: 'monospace', minWidth: 100, color: '#6366f1', fontWeight: 800 }}>
                    {formatMediaTime(currentTime)} / {formatMediaTime(duration)}
                </div>
            </div>

            {/* Main Area */}
            <div style={{ flexGrow: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                {/* Tracks Pane Header */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 8px' }}>
                    <Music size={14} color="#6366f1" />
                    <span style={{ fontSize: '11px', fontWeight: 800, color: '#e2e8f0', textTransform: 'uppercase', letterSpacing: '0.05em' }}>{t('preview.audio.tracks')}</span>
                </div>
                <div style={{
                    height: '180px', overflowY: 'auto', borderBottom: '2px solid #000',
                    padding: '8px', background: '#12121a'
                }} className="hide-scrollbar">
                    {ufData?.project.tracks.map((track, idx) => (
                        <div
                            key={idx}
                            onClick={() => setSelectedTrackIndex(idx)}
                            style={{
                                marginBottom: 6, display: 'flex', alignItems: 'center', gap: 8, height: 44,
                                background: selectedTrackIndex === idx ? '#1e1e2d' : '#161620',
                                borderRadius: 8, padding: '0 12px', position: 'relative',
                                border: selectedTrackIndex === idx ? '1px solid #6366f166' : '1px solid rgba(255,255,255,0.05)',
                                cursor: 'pointer', transition: 'all 0.2s'
                            }}
                        >
                            <button
                                onClick={(e) => {
                                    e.stopPropagation();
                                    const next = [...trackEnabled];
                                    const isNowEnabled = !next[idx];
                                    next[idx] = isNowEnabled;
                                    setTrackEnabled(next);

                                    if (ufData) {
                                        startSynthesisLoop(currentTime * 1000, ufData, next);
                                        if (isPlaying) {
                                            if (isNowEnabled) {
                                                scheduleNotesFrom(currentTime, ufData, next, idx);
                                            } else {
                                                stopTrackNotes(idx);
                                            }
                                        }
                                    }
                                }}
                                style={{ background: 'none', border: 'none', color: trackEnabled[idx] ? '#6366f1' : '#444', cursor: 'pointer', padding: 0 }}
                            >
                                {trackEnabled[idx] ? <CheckCircle2 size={18} /> : <Circle size={18} />}
                            </button>

                            <div style={{ display: 'flex', flexDirection: 'column', width: 120 }}>
                                <span style={{ fontSize: '11px', fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{track.name}</span>
                                <span style={{ fontSize: '9px', opacity: 0.5 }}>{t('preview.audio.noteCount', { count: track.notes.length })}</span>
                            </div>

                            {/* Clip Preview */}
                            <div style={{
                                flexGrow: 1, height: '32px', background: '#08080c',
                                borderRadius: 4, overflow: 'hidden', position: 'relative',
                                border: '1px solid rgba(255,255,255,0.03)'
                            }}>
                                <TrackClipPreview
                                    notes={track.notes}
                                    totalTicks={duration * TICKS_PER_SECOND * (ufData.project.tempos[0]?.bpm || 120) / 60}
                                    color={`hsla(${(idx * 137) % 360}, 70%, 60%, 1)`}
                                    currentTime={currentTime}
                                    duration={duration}
                                    renderedStatus={synthesisProgress[idx] || []}
                                    onSeek={handleSeek}
                                />
                            </div>
                        </div>
                    ))}
                </div>

                {/* Piano Roll Area */}
                <div style={{ flex: 1, display: 'flex', overflow: 'hidden', position: 'relative' }}>
                    {/* Piano Keys Sidebar */}
                    <div
                        ref={pianoRef}
                        className="hide-scrollbar"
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
                                paddingRight: 4, fontSize: '8px', fontWeight: 900,
                                color: k.black ? '#475569' : '#1e293b',
                            }}>
                                {!k.black && k.label.startsWith('C') ? k.label : ''}
                            </div>
                        ))}
                    </div>

                    {/* Scrollable Viewport */}
                    <div style={{ flex: 1, position: 'relative', background: '#08080c', overflow: 'hidden' }}>
                        <div
                            ref={scrollRef}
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

            <style>{`
                .hide-scrollbar::-webkit-scrollbar { display: none; }
                .hide-scrollbar { -ms-overflow-style: none; scrollbar-width: none; }

                /* Custom Scrollbar for DAW aesthetic */
                ::-webkit-scrollbar {
                    width: 10px;
                    height: 10px;
                }
                ::-webkit-scrollbar-track {
                    background: #0d0d14;
                }
                ::-webkit-scrollbar-thumb {
                    background: #333345;
                    border-radius: 5px;
                    border: 2px solid #0d0d14;
                }
                ::-webkit-scrollbar-thumb:hover {
                    background: #444460;
                }
                ::-webkit-scrollbar-corner {
                    background: #0d0d14;
                }
            `}</style>
        </div>
    );
};

export default VocaloidPreview;
