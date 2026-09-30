import React, { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Volume2, VolumeX, Settings, Activity, Waves, Image as ImageIcon, FileText } from 'lucide-react';
import VerticalResetSlider from './VerticalResetSlider';
import PlaybackToggleButton from './PlaybackToggleButton';
import TranscriptPanel from '../Common/TranscriptPanel';
import {
    FRAME_STEP_SECONDS,
    MEDIA_SHORTCUT_ROOT_PROPS,
    focusMediaPlayerRoot,
    focusMediaPlayerRootOnPress,
    formatPlaybackRate,
    handleMediaShortcutKey,
    nextPlaybackRate,
} from '../Common/mediaShortcuts';
import { toggleFullscreenFor } from '../Common/fullscreen';
import { buildContentUrl, buildThumbnailUrl } from '../Common/fileUrls';
import { NARROW_BREAKPOINT } from '../Common/useElementWidth';

interface AudioAnalysisPlayerProps {
    fileUuid: string;
    filename: string;
    compact?: boolean;
    onClose?: () => void;
    shareToken?: string;
    shareSubPath?: string;
    storageMode?: 'Object' | 'FileSystem' | 'GoogleDrive';
}

const EQ_BANDS = [
    { freq: 25, label: '25' },
    { freq: 40, label: '40' },
    { freq: 63, label: '63' },
    { freq: 100, label: '100' },
    { freq: 160, label: '160' },
    { freq: 250, label: '250' },
    { freq: 400, label: '400' },
    { freq: 630, label: '630' },
    { freq: 1000, label: '1k' },
    { freq: 1600, label: '1.6k' },
    { freq: 2500, label: '2.5k' },
    { freq: 4000, label: '4k' },
    { freq: 6300, label: '6.3k' },
    { freq: 10000, label: '10k' },
    { freq: 16000, label: '16k' },
    { freq: 20000, label: '20k' },
    { freq: 24000, label: '24k' }
];

/**
 * The trace colour of the oscilloscope and of the compact line spectrum.
 *
 * A canvas context takes a parsed colour, so `ctx.strokeStyle =
 * 'var(--accent-primary)'` is silently ignored - which is why the compact
 * spectrum was being drawn in the default black. Written out once here
 * instead, and deliberately fixed across themes: the trace sits on
 * `--media-ground`, which does not move with the theme either. This is
 * indigo-500, between the two themes' accents.
 */
const TRACE_COLOR = '#6366f1';
/** The bottom of the level meter's scale; at or below it nothing is lit. */
const METER_FLOOR_DB = -60;

const getFreqMagnitude = (
    data: Uint8Array,
    freq: number,
    sampleRate: number,
    fftSize: number
) => {
    const bin = freq / (sampleRate / fftSize);
    const i0 = Math.floor(bin);
    const i1 = Math.min(data.length - 1, i0 + 1);
    if (i0 < 0 || i0 >= data.length) return 0;
    const t = Math.max(0, Math.min(1, bin - i0));
    return data[i0] * (1 - t) + data[i1] * t;
};

const AudioAnalysisPlayer: React.FC<AudioAnalysisPlayerProps> = ({ fileUuid, filename, compact = false, shareToken, shareSubPath, storageMode }) => {
    const { t } = useTranslation();
    // --- State ---
    const [isPlaying, setIsPlaying] = useState(false);
    const [currentTime, setCurrentTime] = useState(0);
    const [duration, setDuration] = useState(0);
    const [volume, setVolume] = useState(1.0);
    const [isMuted, setIsMuted] = useState(false);
    const [playbackRate, setPlaybackRate] = useState(1);
    // Transient overlay that reports what a shortcut key just did; the rate in
    // particular has no other on-screen control here.
    const [shortcutHint, setShortcutHint] = useState<{ id: number; text: string } | null>(null);

    // EQ State
    const [showEq, setShowEq] = useState(false);
    const [eqEnabled, setEqEnabled] = useState(true);
    const [eqGains, setEqGains] = useState<number[]>(new Array(EQ_BANDS.length).fill(0));
    const [showTranscript, setShowTranscript] = useState(false);
    // Caption overlay toggled from inside the transcript panel; independent of the panel.
    const [showSubtitles, setShowSubtitles] = useState(false);

    // Visualization State
    const [visType, setVisType] = useState<'spectrum' | 'scope' | 'artwork'>('spectrum');
    const [hasArtwork, setHasArtwork] = useState(false);
    const [visChangedByUser, setVisChangedByUser] = useState(false);
    const [isNarrowLayout, setIsNarrowLayout] = useState(false);

    // --- Refs (Web Audio) ---
    const audioContextRef = useRef<AudioContext | null>(null);
    const sourceRef = useRef<MediaElementAudioSourceNode | null>(null);
    const gainNodeRef = useRef<GainNode | null>(null);
    const monitorNodeRef = useRef<GainNode | null>(null);
    const analyserRef = useRef<AnalyserNode | null>(null); // Main visualizer
    const splitRef = useRef<ChannelSplitterNode | null>(null);
    const analyserLRef = useRef<AnalyserNode | null>(null);
    const analyserRRef = useRef<AnalyserNode | null>(null);
    const eqFiltersRef = useRef<BiquadFilterNode[]>([]);

    // DOM Refs
    const rootRef = useRef<HTMLDivElement | null>(null);
    const audioElRef = useRef<HTMLAudioElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const meterCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const animationFrameRef = useRef<number>(0);
    const playbackRateRef = useRef(1);
    const shortcutHintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    // Peak levels for meter (dB)
    const peaksRef = useRef({ L: -100, R: -100, LTime: 0, RTime: 0 });
    const isSlimTransport = compact || isNarrowLayout;
    const controlsBarHeight = isSlimTransport ? 56 : 80;

    // --- Helpers ---
    const formatTime = (seconds: number) => {
        if (!isFinite(seconds) || isNaN(seconds)) return "0:00";
        const m = Math.floor(seconds / 60);
        const s = Math.floor(seconds % 60);
        return `${m}:${s.toString().padStart(2, '0')}`;
    };

    useLayoutEffect(() => {
        const element = rootRef.current;
        if (!element) return;

        const updateLayout = (width: number) => {
            setIsNarrowLayout(width < NARROW_BREAKPOINT);
        };

        updateLayout(element.getBoundingClientRect().width);

        if (typeof ResizeObserver === 'undefined') {
            const handleResize = () => {
                updateLayout(element.getBoundingClientRect().width);
            };

            window.addEventListener('resize', handleResize);
            return () => window.removeEventListener('resize', handleResize);
        }

        const observer = new ResizeObserver((entries) => {
            const width = entries[0]?.contentRect.width ?? element.getBoundingClientRect().width;
            updateLayout(width);
        });
        observer.observe(element);

        return () => observer.disconnect();
    }, []);

    const isPhysicalStorage = storageMode === 'FileSystem' || (!storageMode && fileUuid && /^\d+$/.test(fileUuid));

    const resolveThumbnailUrl = () => {
        if (isPhysicalStorage) return '';
        return buildThumbnailUrl(fileUuid, shareToken);
    };

    // The audio graph below is built once per source; later volume changes are
    // applied to the live GainNode by the Volume Updates effect, so the setup only
    // needs the volume current at creation time without re-running for it.
    const readInitialVolume = useEffectEvent(() => volume);

    // --- Initialization ---
    useEffect(() => {
        // Create Audio element programmatically to avoid "already connected" error in Strict Mode
        const audio = new Audio();
        audio.crossOrigin = "anonymous";

        audio.src = buildContentUrl(fileUuid, shareToken);
        audio.playbackRate = playbackRateRef.current;
        audioElRef.current = audio;

        // 1. Initialize AudioContext
        const CtxClass = window.AudioContext || (window as any).webkitAudioContext;
        const ctx = new CtxClass();
        audioContextRef.current = ctx;

        // 2. Create Nodes
        const source = ctx.createMediaElementSource(audio);
        sourceRef.current = source;

        const gainNode = ctx.createGain();
        gainNode.gain.value = readInitialVolume();
        gainNodeRef.current = gainNode;
        const monitorNode = ctx.createGain();
        monitorNode.gain.value = 1.0;
        monitorNodeRef.current = monitorNode;

        const analyser = ctx.createAnalyser();
        analyser.fftSize = 4096;
        analyser.smoothingTimeConstant = 0.8;
        analyserRef.current = analyser;

        const splitter = ctx.createChannelSplitter(2);
        splitRef.current = splitter;

        const analyserL = ctx.createAnalyser();
        analyserL.fftSize = 1024; // smaller for meter
        analyserL.smoothingTimeConstant = 0.3; // faster response
        analyserLRef.current = analyserL;

        const analyserR = ctx.createAnalyser();
        analyserR.fftSize = 1024;
        analyserR.smoothingTimeConstant = 0.3;
        analyserRRef.current = analyserR;

        // 3. Create EQ Filters
        const filters: BiquadFilterNode[] = [];
        EQ_BANDS.forEach(band => {
            const filter = ctx.createBiquadFilter();
            filter.type = 'peaking';
            // Clamp to Nyquist for non-hires content while allowing hi-res bands when available.
            filter.frequency.value = Math.min(band.freq, (ctx.sampleRate / 2) * 0.98);
            filter.Q.value = 2.1;
            filter.gain.value = 0;
            filters.push(filter);
        });
        eqFiltersRef.current = filters;

        // 4. Connect Graph
        // Path A: Source -> EQ Chain -> Gain -> Monitor -> Destination
        // Path B: Monitor -> Analyser (Main Vis)
        // Path C: Monitor -> Splitter -> Analyser L/R (Meter)

        // EQ Chain
        let lastNode: AudioNode = source;
        filters.forEach(f => {
            lastNode.connect(f);
            lastNode = f;
        });
        // Connect end of EQ to Gain
        lastNode.connect(gainNode);
        gainNode.connect(monitorNode);
        monitorNode.connect(ctx.destination);

        // Visualizers tap from post-gain output (what the user actually hears).
        monitorNode.connect(analyser);
        monitorNode.connect(splitter);
        splitter.connect(analyserL, 0);
        splitter.connect(analyserR, 1);

        // Event Listeners
        const onTimeUpdate = () => setCurrentTime(audio.currentTime);
        const onDurationChange = () => setDuration(audio.duration);
        const onEnded = () => setIsPlaying(false);
        const onPlay = () => setIsPlaying(true);
        const onPause = () => setIsPlaying(false);
        // Error handling
        const onError = (e: Event) => console.error("Audio Load Error", e);

        audio.addEventListener('timeupdate', onTimeUpdate);
        audio.addEventListener('durationchange', onDurationChange);
        audio.addEventListener('ended', onEnded);
        audio.addEventListener('play', onPlay);
        audio.addEventListener('pause', onPause);
        audio.addEventListener('error', onError);

        /*
        // Auto play only if NOT compact (Respect autoplay policy: wait for gesture)
        if (!compact) {
            audio.play().catch(e => console.warn("Auto-play blocked", e));
        }
        */

        return () => {
            audio.pause();
            audio.src = '';
            audio.removeEventListener('timeupdate', onTimeUpdate);
            audio.removeEventListener('durationchange', onDurationChange);
            audio.removeEventListener('ended', onEnded);
            audio.removeEventListener('play', onPlay);
            audio.removeEventListener('pause', onPause);
            audio.removeEventListener('error', onError);

            if (ctx.state !== 'closed') ctx.close();
        };
    }, [fileUuid, compact, shareToken, shareSubPath]); // Re-run if source changes

    // --- Artwork mode defaults ---
    // Per-source view state (artwork, visualizer choice, open panels) is reset when
    // the audio source changes. This is done during render by comparing against the
    // previously rendered source so the stale state never reaches the screen;
    // volume / EQ / playback rate intentionally survive a source change.
    const [prevSource, setPrevSource] = useState({ fileUuid, shareToken, shareSubPath });
    if (prevSource.fileUuid !== fileUuid || prevSource.shareToken !== shareToken || prevSource.shareSubPath !== shareSubPath) {
        setPrevSource({ fileUuid, shareToken, shareSubPath });
        setHasArtwork(false);
        setVisChangedByUser(false);
        setVisType('spectrum');
        setShowEq(false);
        setShowTranscript(false);
        setShowSubtitles(false);
    }

    // --- EQ Updates ---
    useEffect(() => {
        eqFiltersRef.current.forEach((filter, i) => {
            // We need to make sure filter is valid.
            // The filters are created in the mounting effect, so this effect should run after.
            if (filter) {
                const v = eqEnabled ? eqGains[i] : 0;
                filter.gain.setTargetAtTime(v, audioContextRef.current?.currentTime || 0, 0.1);
            }
        });
    }, [eqGains, eqEnabled]);

    // --- Playback Rate ---
    useEffect(() => {
        playbackRateRef.current = playbackRate;
        if (audioElRef.current) audioElRef.current.playbackRate = playbackRate;
    }, [playbackRate]);

    useEffect(() => () => {
        if (shortcutHintTimerRef.current) clearTimeout(shortcutHintTimerRef.current);
    }, []);

    // --- Volume Updates ---
    useEffect(() => {
        if (gainNodeRef.current && audioContextRef.current) {
            const v = isMuted ? 0 : volume;
            gainNodeRef.current.gain.setTargetAtTime(v, audioContextRef.current.currentTime, 0.1);
        }
    }, [volume, isMuted]);

    // --- Visualization Loop ---
    // Runs while the audio plays, and after it stops only until the meter has
    // fallen back to the floor (the peak hold decays over a few seconds); a
    // paused player used to redraw the same silent frame every frame for as
    // long as it stayed open (PA-265). A change of what is drawn (the
    // visualiser, the layout that resizes the meter) re-runs the effect, which
    // draws again.
    useEffect(() => {
        const draw = () => {
            if (!analyserRef.current || !canvasRef.current || !meterCanvasRef.current) {
                if (isPlaying) animationFrameRef.current = requestAnimationFrame(draw);
                return;
            }

            // 1. Draw Main Viz (Spectrum / Scope)
            if (!compact) {
                const canvas = canvasRef.current;
                const ctx = canvas.getContext('2d')!;
                const w = canvas.width;
                const h = canvas.height;
                const analyser = analyserRef.current;

                ctx.clearRect(0, 0, w, h);

                if (visType === 'artwork') {
                    // Artwork mode uses image rendering; no canvas drawing needed here.
                } else if (visType === 'spectrum') {
                    const bufferLength = analyser.frequencyBinCount;
                    const dataArray = new Uint8Array(bufferLength);
                    analyser.getByteFrequencyData(dataArray);

                    const minFreq = 20;
                    const maxFreq = Math.max(minFreq + 1, Math.min(24000, (analyser.context.sampleRate / 2) * 0.98));
                    const barCount = Math.max(48, Math.floor(w / 3));
                    const barWidth = w / barCount;
                    const logBase = maxFreq / minFreq;

                    for (let i = 0; i < barCount; i++) {
                        const t = i / Math.max(1, barCount - 1);
                        const freq = minFreq * Math.pow(logBase, t);
                        const mag = getFreqMagnitude(dataArray, freq, analyser.context.sampleRate, analyser.fftSize);
                        const barHeight = (mag / 255) * h;
                        const x = i * barWidth;

                        // Drawing data: the ramp maps a bar's position in the
                        // spectrum to a hue, so it describes the audio and is not
                        // re-tinted with the chrome.
                        const hue = (i / barCount) * 300 + 200; // Blue-ish to Purple
                        ctx.fillStyle = `hsla(${hue}, 80%, 60%, 0.8)`;
                        ctx.fillRect(x, h - barHeight, Math.max(1, barWidth - 1), barHeight);
                    }
                } else {
                    // Oscilloscope
                    const bufferLength = analyser.fftSize;
                    const dataArray = new Uint8Array(bufferLength);
                    analyser.getByteTimeDomainData(dataArray);

                    ctx.lineWidth = 2;
                    ctx.strokeStyle = TRACE_COLOR;
                    ctx.beginPath();

                    const sliceWidth = w * 1.0 / bufferLength;
                    let x = 0;

                    for (let i = 0; i < bufferLength; i++) {
                        const v = dataArray[i] / 128.0;
                        const y = v * h / 2;

                        if (i === 0) ctx.moveTo(x, y);
                        else ctx.lineTo(x, y);

                        x += sliceWidth;
                    }
                    ctx.lineTo(w, h / 2);
                    ctx.stroke();
                }
            } else {
                // Compact mode: simplified visualizer (just oscilloscope-like wave or simple spectrum)
                // Let's use simple spectrum
                const canvas = canvasRef.current;
                const ctx = canvas.getContext('2d')!;
                const w = canvas.width;
                const h = canvas.height;
                const analyser = analyserRef.current;

                ctx.clearRect(0, 0, w, h);

                const bufferLength = analyser.frequencyBinCount;
                const dataArray = new Uint8Array(bufferLength);
                analyser.getByteFrequencyData(dataArray);

                // Draw line spectrum
                ctx.beginPath();
                ctx.strokeStyle = TRACE_COLOR;
                ctx.lineWidth = 1;

                const minFreq = 20;
                const maxFreq = Math.max(minFreq + 1, Math.min(24000, (analyser.context.sampleRate / 2) * 0.98));
                const pointCount = Math.max(64, Math.floor(w / 2));
                const logBase = maxFreq / minFreq;

                for (let i = 0; i < pointCount; i++) {
                    const x = (i / Math.max(1, pointCount - 1)) * w;
                    const t = i / Math.max(1, pointCount - 1);
                    const freq = minFreq * Math.pow(logBase, t);
                    const mag = getFreqMagnitude(dataArray, freq, analyser.context.sampleRate, analyser.fftSize);
                    const v = mag / 255.0;
                    const y = h - (v * h);
                    if (i === 0) ctx.moveTo(x, y);
                    else ctx.lineTo(x, y);
                }
                ctx.stroke();
            }

            // 2. Draw Stereo Meter
            const mCanvas = meterCanvasRef.current;
            const mCtx = mCanvas.getContext('2d')!;
            const mw = mCanvas.width;
            const mh = mCanvas.height;

            mCtx.clearRect(0, 0, mw, mh);

            // Get levels (Logarithmic dB)
            const getDB = (analyserNode: AnalyserNode | null) => {
                if (!analyserNode) return -100;
                const pcmData = new Uint8Array(analyserNode.fftSize);
                analyserNode.getByteTimeDomainData(pcmData);
                let sum = 0;
                for (let i = 0; i < pcmData.length; i++) {
                    const val = (pcmData[i] - 128) / 128.0;
                    sum += val * val;
                }
                const rms = Math.sqrt(sum / pcmData.length);
                if (rms <= 0) return -100;
                // Convert to dB: 20 * log10(rms)
                // 0dB = full scale. -60dB is practically silent.
                return 20 * Math.log10(rms);
            };

            const dbL = getDB(analyserLRef.current);
            const dbR = getDB(analyserRRef.current);

            // Update Peaks
            const now = Date.now();
            if (dbL > peaksRef.current.L) {
                peaksRef.current.L = dbL;
                peaksRef.current.LTime = now;
            } else if (now - peaksRef.current.LTime > 1500) {
                peaksRef.current.L -= 0.5; // Slow decay after hold
            }

            if (dbR > peaksRef.current.R) {
                peaksRef.current.R = dbR;
                peaksRef.current.RTime = now;
            } else if (now - peaksRef.current.RTime > 1500) {
                peaksRef.current.R -= 0.5;
            }

            const drawMeterBar = (db: number, peak: number, x: number) => {
                const barWidth = (mw / 2) - 6;
                const barHeight = mh - 8;
                const startY = 4;

                // Scale dB (-60 to 0) to height
                const getLevelY = (val: number) => {
                    const normalized = Math.max(0, (val + 60) / 60);
                    return startY + barHeight * (1 - normalized);
                };

                const currentY = getLevelY(db);
                const peakY = getLevelY(peak);

                // No individual track background (fixed visual clutter)

                // Segments
                const segmentCount = 12;
                const gap = 1;
                const segH = (barHeight / segmentCount) - gap;
                for (let i = 0; i < segmentCount; i++) {
                    const segY = startY + (i * (segH + gap));
                    const segDB = - (i / segmentCount) * 60;

                    if (segY >= currentY) {
                        // Drawing data, not status: a level meter's red / amber /
                        // green ladder is how the instrument reads, and it is drawn
                        // on a canvas the token layer cannot reach in any case.
                        if (segDB > -6) mCtx.fillStyle = '#f87171'; // Red
                        else if (segDB > -18) mCtx.fillStyle = '#fbbf24'; // Yellow
                        else mCtx.fillStyle = '#34d399'; // Green
                    } else {
                        // Very subtle "off" segment
                        mCtx.fillStyle = 'rgba(255, 255, 255, 0.03)';
                    }
                    mCtx.fillRect(x, segY, barWidth, segH);
                }

                // Peak Hold Line
                if (peak > -60) {
                    mCtx.fillStyle = peak > -6 ? '#f87171' : (peak > -18 ? '#fbbf24' : '#34d399');
                    mCtx.globalAlpha = 0.6;
                    mCtx.fillRect(x, peakY, barWidth, 1);
                    mCtx.globalAlpha = 1.0;
                }
            };

            drawMeterBar(dbL, peaksRef.current.L, 4);
            drawMeterBar(dbR, peaksRef.current.R, mw / 2 + 2);

            // Labels
            mCtx.fillStyle = 'rgba(255, 255, 255, 0.15)';
            mCtx.font = '600 7px Inter';
            mCtx.textAlign = 'center';
            mCtx.fillText('L', 4 + (mw / 4) - 2, mh - 1);
            mCtx.fillText('R', mw / 2 + 2 + (mw / 4) - 2, mh - 1);

            const settled = Math.max(dbL, dbR, peaksRef.current.L, peaksRef.current.R) <= METER_FLOOR_DB;
            if (isPlaying || !settled) animationFrameRef.current = requestAnimationFrame(draw);
        };

        draw();
        return () => cancelAnimationFrame(animationFrameRef.current);
    }, [visType, compact, isPlaying, isSlimTransport]);


    // --- Handlers ---
    const togglePlay = () => {
        const el = audioElRef.current;
        if (!el) return;
        if (el.paused) {
            if (audioContextRef.current?.state === 'suspended') {
                audioContextRef.current.resume();
            }
            el.play();
        } else {
            el.pause();
        }
    };

    const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
        const time = parseFloat(e.target.value);
        if (audioElRef.current) {
            audioElRef.current.currentTime = time;
            setCurrentTime(time);
            setDuration(audioElRef.current.duration); // Force update
        }
    };

    const resetEQ = () => {
        setEqGains(new Array(EQ_BANDS.length).fill(0));
    };

    const handleTranscriptSeek = (seconds: number) => {
        const el = audioElRef.current;
        if (!el) return;
        const nextTime = Math.max(0, seconds);
        el.currentTime = nextTime;
        setCurrentTime(nextTime);
        setDuration(el.duration);
    };

    const toggleTranscript = () => {
        if (showTranscript) {
            setShowTranscript(false);
            return;
        }
        setShowEq(false);
        setShowTranscript(true);
    };

    const flashShortcutHint = (text: string) => {
        if (shortcutHintTimerRef.current) clearTimeout(shortcutHintTimerRef.current);
        setShortcutHint({ id: Date.now(), text });
        shortcutHintTimerRef.current = setTimeout(() => {
            shortcutHintTimerRef.current = null;
            setShortcutHint(null);
        }, 900);
    };

    const seekTo = (seconds: number) => {
        const el = audioElRef.current;
        if (!el) return;
        const maxTime = Number.isFinite(el.duration) ? el.duration : Number.POSITIVE_INFINITY;
        const nextTime = Math.min(maxTime, Math.max(0, seconds));
        el.currentTime = nextTime;
        setCurrentTime(nextTime);
    };

    const seekBy = (deltaSeconds: number) => {
        const el = audioElRef.current;
        if (!el) return;
        seekTo(el.currentTime + deltaSeconds);
        flashShortcutHint(`${deltaSeconds < 0 ? '-' : '+'}${Math.round(Math.abs(deltaSeconds))}s`);
    };

    const seekToFraction = (fraction: number) => {
        const el = audioElRef.current;
        if (!el || !Number.isFinite(el.duration) || el.duration <= 0) return;
        seekTo(el.duration * fraction);
    };

    // `,` / `.` step by a frame's worth of audio, paused, like YouTube.
    const stepFrame = (direction: -1 | 1) => {
        const el = audioElRef.current;
        if (!el) return;
        if (!el.paused) el.pause();
        seekTo(el.currentTime + direction * FRAME_STEP_SECONDS);
    };

    const volumeHint = (level: number) => `${t('preview.volume', 'Volume')} ${Math.round(level * 100)}%`;

    const adjustVolume = (delta: number) => {
        // Step from the remembered level, so nudging up while muted unmutes at
        // roughly where playback left off rather than at 5%.
        const next = Math.min(1, Math.max(0, volume + delta));
        setVolume(next);
        setIsMuted(next === 0);
        flashShortcutHint(next === 0 ? t('preview.mute', 'Mute') : volumeHint(next));
    };

    const toggleMute = () => {
        const nextMuted = !isMuted;
        setIsMuted(nextMuted);
        flashShortcutHint(nextMuted ? t('preview.mute', 'Mute') : volumeHint(volume));
    };

    const stepPlaybackRate = (direction: -1 | 1) => {
        const nextRate = nextPlaybackRate(playbackRate, direction);
        if (nextRate === playbackRate) return;
        setPlaybackRate(nextRate);
        flashShortcutHint(formatPlaybackRate(nextRate));
    };

    const toggleSubtitleOverlay = () => {
        const next = !showSubtitles;
        setShowSubtitles(next);
        flashShortcutHint(next
            ? t('preview.transcriptSubtitleShow', 'Show subtitles')
            : t('preview.transcriptSubtitleHide', 'Hide subtitles'));
    };

    // YouTube-compatible keys, live only while the player root holds focus.
    const handleShortcutKey = (event: React.KeyboardEvent<HTMLDivElement>) => handleMediaShortcutKey(event, {
        togglePlay,
        seekBy,
        seekToFraction,
        stepFrame,
        adjustVolume,
        toggleMute,
        // The sidebar's mini player has no room to go fullscreen.
        toggleFullscreen: compact ? undefined : () => toggleFullscreenFor(rootRef.current),
        toggleTranscript,
        toggleSubtitles: toggleSubtitleOverlay,
        stepPlaybackRate,
    });

    // Arm the shortcut keys as soon as a full-size audio preview opens.
    useEffect(() => {
        if (compact) return;
        focusMediaPlayerRoot(rootRef.current);
    }, [compact, fileUuid]);

    const seekSlider = (
        <input
            type="range"
            min="0"
            max={duration || 100}
            step="0.1"
            value={currentTime}
            onChange={handleSeek}
            style={{
                width: '100%',
                height: 6,
                accentColor: 'var(--accent-primary)',
                cursor: 'pointer'
            }}
            aria-label={t('preview.audio.seekPosition', 'Seek position')}
        />
    );

    return (
        <div
            ref={rootRef}
            {...MEDIA_SHORTCUT_ROOT_PROPS}
            // `.vw-shell` owns the ground, the column layout and the positioning
            // context the transcript panel and the hint badge are anchored to. The
            // spread already carries a className (`no-preview-key-nav`, which tells
            // the shortcut dispatcher to leave Space and the volume keys to us), so
            // the shell is joined onto it rather than replacing it.
            className={`${MEDIA_SHORTCUT_ROOT_PROPS.className} vw-shell`}
            onKeyDown={handleShortcutKey}
            onPointerDown={(event) => focusMediaPlayerRootOnPress(rootRef.current, event.target)}
            // no-outline: focusable only to receive media keys; the transport bar shows the state
            style={{ outline: 'none' }}
        >
            {/* Shortcut feedback */}
            {!compact && shortcutHint && (
                <div
                    key={shortcutHint.id}
                    aria-live="polite"
                    className="vw-plate"
                    // Placed inline rather than with a `.vw-plate--*` modifier:
                    // there is no top-centre variant.
                    style={{
                        position: 'absolute',
                        top: 16,
                        left: '50%',
                        transform: 'translateX(-50%)',
                        padding: 'var(--space-3) var(--space-5)',
                        borderRadius: 'var(--radius-pill)',
                        fontSize: 'var(--text-3)',
                        fontWeight: 'var(--weight-semibold)',
                        letterSpacing: '0.02em',
                        pointerEvents: 'none',
                        zIndex: 30
                    }}
                >
                    {shortcutHint.text}
                </div>
            )}
            {/* Audio Element (programmatically created) */}

            {/* VISUALIZER AREA - Only in full mode */}
            {!compact && (
                // `.vw-stage`: the visualiser and the embedded artwork are the
                // file's own pixels, so the ground under them stays fixed in
                // every theme rather than lightening with the chrome.
                <div className="vw-stage">
                    {/* Main Canvas (Spectrum/Scope) */}
                    <canvas
                        ref={canvasRef}
                        width={800} height={300}
                        style={{
                            width: '100%', height: '100%',
                            position: 'absolute', inset: 0,
                            display: visType === 'artwork' ? 'none' : 'block'
                        }}
                    />

                    {visType === 'artwork' && hasArtwork && (
                        <img
                            src={resolveThumbnailUrl()}
                            alt={`${filename} artwork`}
                            style={{
                                width: '100%',
                                height: '100%',
                                objectFit: 'contain',
                                position: 'absolute',
                                inset: 0
                            }}
                        />
                    )}

                    <img
                        src={resolveThumbnailUrl()}
                        alt=""
                        style={{ display: 'none' }}
                        onLoad={() => {
                            setHasArtwork(true);
                            // Show the artwork as soon as it is available unless the
                            // user already picked a visualizer for this source.
                            if (!visChangedByUser) setVisType('artwork');
                        }}
                        onError={() => {
                            setHasArtwork(false);
                            if (visType === 'artwork') setVisType('spectrum');
                        }}
                    />

                    {/* VIS SWITCHER */}
                    {/* The switcher floats on the stage, so it is a plate of
                        `.vw-media-btn`s rather than app chrome: `.glass` and a
                        grey `#aaa` here both invert to dark-on-dark the moment
                        the app is in the light theme. */}
                    <div
                        className="vw-plate"
                        style={{
                            position: 'absolute', top: 16, right: 16,
                            gap: 'var(--space-2)', padding: 'var(--space-2)'
                        }}
                    >
                        <button
                            onClick={() => {
                                setVisChangedByUser(true);
                                setVisType('spectrum');
                            }}
                            className={`vw-media-btn${visType === 'spectrum' ? ' is-active' : ''}`}
                            style={{ width: 32, height: 32 }}
                            title={t('preview.audio.spectrumAnalyzer')}
                        >
                            <Activity size={16} />
                        </button>
                        <button
                            onClick={() => {
                                setVisChangedByUser(true);
                                setVisType('scope');
                            }}
                            className={`vw-media-btn${visType === 'scope' ? ' is-active' : ''}`}
                            style={{ width: 32, height: 32 }}
                            title={t('preview.audio.oscilloscope')}
                        >
                            <Waves size={16} />
                        </button>
                        {hasArtwork && (
                            <button
                                onClick={() => {
                                    setVisChangedByUser(true);
                                    setVisType('artwork');
                                }}
                                className={`vw-media-btn${visType === 'artwork' ? ' is-active' : ''}`}
                                style={{ width: 32, height: 32 }}
                                title={t('preview.audio.artwork')}
                            >
                                <ImageIcon size={16} />
                            </button>
                        )}
                    </div>

                    {/* EQ Overlay Panel */}
                    {showEq && !isSlimTransport && (
                        // The equaliser covers the stage, artwork included, so it
                        // is an on-media plate: `--on-media-*` holds the same
                        // values in every theme, which is what keeps the labels
                        // legible over whatever is behind them.
                        <div style={{
                            position: 'absolute', inset: 0,
                            background: 'var(--on-media-plate-strong)',
                            backdropFilter: 'blur(10px)',
                            padding: 'var(--space-8)',
                            display: 'flex', flexDirection: 'column',
                            color: 'var(--on-media-text)',
                            zIndex: 10
                        }}>
                            {/* EQ Controls (Existing code) ... */}
                            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 'var(--space-6)' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-5)' }}>
                                    <span style={{ fontWeight: 'var(--weight-bold)' }}>{t('preview.audio.bandEq', { count: EQ_BANDS.length })}</span>
                                    <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', cursor: 'pointer', fontSize: 'var(--text-2)' }}>
                                        <div className="switch">
                                            <input
                                                type="checkbox"
                                                checked={eqEnabled}
                                                onChange={e => setEqEnabled(e.target.checked)}
                                            />
                                            <span className="slider round"></span>
                                        </div>
                                        {t('preview.audio.enable')}
                                    </label>
                                </div>
                                <button onClick={resetEQ} className="vw-media-btn" style={{
                                    border: '1px solid var(--on-media-border)',
                                    padding: 'var(--space-1) var(--space-4)', fontSize: 'var(--text-2)'
                                }}>{t('preview.reset')}</button>
                            </div>
                            <div style={{
                                flex: 1,
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'flex-end',
                                gap: 'var(--space-2)'
                            }}>
                                {EQ_BANDS.map((band, i) => (
                                    <div key={i} style={{
                                        display: 'flex', flexDirection: 'column', alignItems: 'center',
                                        gap: 'var(--space-4)', height: '100%', flex: 1
                                    }}>

                                        <div style={{ flex: 1, position: 'relative', width: '100%', display: 'flex', justifyContent: 'center' }}>
                                            <VerticalResetSlider
                                                min={-12}
                                                max={12}
                                                step={0.1}
                                                value={eqGains[i]}
                                                defaultValue={0}
                                                onChange={(next) => {
                                                    const newGains = [...eqGains];
                                                    newGains[i] = next;
                                                    setEqGains(newGains);
                                                }}
                                                disabled={!eqEnabled}
                                                style={{ width: 8, opacity: eqEnabled ? 1 : 0.5 }}
                                            />
                                        </div>
                                        <div style={{ textAlign: 'center' }}>
                                            <div style={{ fontSize: 'var(--text-1)', color: 'var(--accent-primary)', marginBottom: 'var(--space-1)' }}>
                                                {eqGains[i] > 0 ? '+' : ''}{eqGains[i].toFixed(0)}
                                            </div>
                                            <div style={{ fontSize: 'var(--text-1)', color: 'var(--on-media-text-muted)', transform: 'rotate(-45deg)', transformOrigin: 'center', whiteSpace: 'nowrap' }}>
                                                {band.label}
                                            </div>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}
                </div>
            )}

            {/* CONTROLS BAR */}
            <div className="vw-bar vw-bar--bottom" style={{
                height: controlsBarHeight,
                padding: isSlimTransport ? '0 var(--space-5)' : '0 var(--space-8)',
                gap: isSlimTransport ? 'var(--space-5)' : 'var(--space-8)'
            }}>
                {/* The meter is a little instrument screen: it draws its own
                    fixed red / amber / green ladder (see `drawMeterBar`), so its
                    ground and frame stay on the media family and do not lighten
                    with the bar around them. */}
                <canvas
                    ref={meterCanvasRef}
                    width={60}
                    height={isSlimTransport ? 40 : 50}
                    style={{
                        background: 'var(--media-ground)',
                        borderRadius: 'var(--radius-1)',
                        flexShrink: 0,
                        border: '1px solid var(--on-media-border)',
                        display: isSlimTransport ? 'none' : 'block'
                    }}
                />

                <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: isSlimTransport ? 'var(--space-4)' : 'var(--space-6)',
                    minWidth: 0,
                    flexShrink: 0
                }}>
                    <PlaybackToggleButton
                        isPlaying={isPlaying}
                        onClick={togglePlay}
                        size={isSlimTransport ? 40 : 48}
                        iconSize={isSlimTransport ? 16 : 24}
                        style={{
                            flexShrink: 0,
                            boxShadow: isSlimTransport ? '0 4px 16px var(--accent-border)' : undefined
                        }}
                    />

                    {!isSlimTransport && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', minWidth: 0 }}>
                            <div className="ui-text-ellipsis" style={{
                                fontSize: 'var(--text-3)',
                                fontWeight: 'var(--weight-semibold)',
                                maxWidth: 220,
}}>
                                {filename}
                            </div>
                            <div style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                                {formatTime(currentTime)} / {formatTime(duration)}
                                {playbackRate !== 1 && (
                                    <span style={{ color: 'var(--accent-primary)' }}>
                                        {' · '}{formatPlaybackRate(playbackRate)}
                                    </span>
                                )}
                            </div>
                        </div>
                    )}
                </div>

                <div style={{
                    flex: 1,
                    minWidth: 0,
                    display: 'flex',
                    alignItems: 'center'
                }}>
                    {seekSlider}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', flexShrink: 0 }}>
                    <button
                        onClick={toggleTranscript}
                        aria-label={showTranscript ? t('preview.transcriptHide', 'Hide transcript') : t('preview.transcriptShow', 'Show transcript')}
                        title={showTranscript ? t('preview.transcriptHide', 'Hide transcript') : t('preview.transcriptShow', 'Show transcript')}
                        className="ui-icon-button ui-icon-button--bordered"
                        // The "open" fill and tint are passed only in that branch
                        // and left `undefined` otherwise, so the class keeps its
                        // hover while the panel is closed.
                        style={{
                            background: showTranscript ? 'var(--accent-soft)' : undefined,
                            color: showTranscript ? 'var(--accent-primary)' : undefined,
                            padding: isSlimTransport ? 'var(--space-3)' : 'var(--space-4)',
                            flexShrink: 0
                        }}
                    >
                        <FileText size={16} />
                    </button>
                </div>

                {!isSlimTransport && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-7)', flexShrink: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                            <button onClick={toggleMute} className="ui-icon-button">
                                {isMuted || volume === 0 ? <VolumeX size={18} /> : <Volume2 size={18} />}
                            </button>
                            <input
                                type="range"
                                min="0"
                                max="1"
                                step="0.01"
                                value={isMuted ? 0 : volume}
                                onChange={e => {
                                    setVolume(parseFloat(e.target.value));
                                    setIsMuted(false);
                                }}
                                onDoubleClick={() => {
                                    setVolume(1.0);
                                    setIsMuted(false);
                                }}
                                style={{ width: 80, height: 4, accentColor: 'var(--text-secondary)', cursor: 'pointer' }}
                            />
                        </div>

                        <button
                            onClick={() => {
                                if (!showEq) {
                                    setShowTranscript(false);
                                }
                                setShowEq(!showEq);
                            }}
                            className="ui-icon-button ui-icon-button--bordered"
                            style={{
                                background: showEq ? 'var(--accent-soft)' : undefined,
                                color: showEq ? 'var(--accent-primary)' : undefined,
                                padding: 'var(--space-4)',
                                gap: 'var(--space-3)'
                            }}
                        >
                            <Settings size={16} />
                            <span style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)' }}>EQ</span>
                        </button>
                    </div>
                )}
            </div>

            <TranscriptPanel
                open={showTranscript}
                subtitles={showSubtitles}
                onSubtitlesChange={setShowSubtitles}
                fileUuid={fileUuid}
                filename={filename}
                currentTime={currentTime}
                onSeek={handleTranscriptSeek}
                onClose={toggleTranscript}
                shareToken={shareToken}
                compact={compact}
                variant="audio"
                placement="right"
                subtitleStyle={{
                    bottom: controlsBarHeight + 12,
                    zIndex: 20,
                }}
                style={{
                    position: 'absolute',
                    top: isSlimTransport ? 12 : 72,
                    right: 12,
                    bottom: controlsBarHeight + 12,
                    width: isSlimTransport ? 'min(320px, calc(100% - 24px))' : 'min(380px, calc(100% - 24px))',
                    zIndex: 20,
                }}
            />
        </div>
    );
};

export default AudioAnalysisPlayer;
