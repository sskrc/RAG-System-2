import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { Play, Pause, Volume2, VolumeX, Maximize, Minimize2, FileText, Loader2, FastForward, RotateCcw, RotateCw, Gauge, Check } from 'lucide-react';
import PreviewSourceMenu from '../Common/PreviewSourceMenu';
import TranscriptPanel from '../Common/TranscriptPanel';
import {
    FRAME_STEP_SECONDS,
    MEDIA_SHORTCUT_ROOT_PROPS,
    PLAYBACK_RATE_OPTIONS,
    focusMediaPlayerRoot,
    formatPlaybackRate,
    handleMediaShortcutKey,
    nextPlaybackRate,
} from '../Common/mediaShortcuts';
import { toggleFullscreenFor, useIsFullscreen } from '../Common/fullscreen';
import { buildContentUrl, buildThumbnailUrl } from '../Common/fileUrls';
import { NARROW_BREAKPOINT } from '../Common/useElementWidth';

interface VideoPlayerProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
    // For sync with sidebar or other external states
    onPlayStateChange?: (playing: boolean) => void;
    onVolumeChange?: (volume: number) => void;
    initialVolume?: number;
    storageMode?: 'Object' | 'FileSystem' | 'GoogleDrive';
    sourceUrl?: string;
    originalSourceUrl?: string;
    posterUrl?: string;
    isPreview?: boolean;
    onLoadOriginal?: () => void;
    onOriginalLoadError?: () => void;
    loadOriginalRequested?: boolean;
    deferOriginalLoad?: boolean;
    seekRequest?: {
        requestId: number;
        seconds: number;
    } | null;
}

// Gesture tuning for the video surface.
// Holding the pointer (mouse or touch) plays at LONG_PRESS_RATE until release.
// Double-tapping (touch only) the left/right half skips back/forward by
// SKIP_SECONDS; the keyboard equivalents live in ../Common/mediaShortcuts.
const LONG_PRESS_MS = 400;
const LONG_PRESS_RATE = 2;
const DOUBLE_TAP_MS = 300;
const TAP_MOVE_TOLERANCE_PX = 12;
const DOUBLE_TAP_DISTANCE_PX = 80;
const SKIP_SECONDS = 10;
const SKIP_FEEDBACK_MS = 650;

interface SurfaceGestureState {
    pointerId: number | null;
    pointerType: string;
    startX: number;
    startY: number;
    moved: boolean;
    longPressTimer: ReturnType<typeof setTimeout> | null;
    longPressActive: boolean;
    previousRate: number;
    resumePaused: boolean;
    lastTapAt: number;
    lastTapX: number;
    lastTapY: number;
    lastTapWasSkip: boolean;
    singleTapTimer: ReturnType<typeof setTimeout> | null;
    // Removes the window-level release listeners installed for the current press.
    detachRelease: (() => void) | null;
}

const createGestureState = (): SurfaceGestureState => ({
    pointerId: null,
    pointerType: 'mouse',
    startX: 0,
    startY: 0,
    moved: false,
    longPressTimer: null,
    longPressActive: false,
    previousRate: 1,
    resumePaused: false,
    lastTapAt: 0,
    lastTapX: 0,
    lastTapY: 0,
    lastTapWasSkip: false,
    singleTapTimer: null,
    detachRelease: null,
});

const VideoPlayer: React.FC<VideoPlayerProps> = ({
    fileUuid,
    filename,
    shareToken,
    onPlayStateChange,
    onVolumeChange,
    initialVolume = 1.0,
    storageMode,
    sourceUrl,
    originalSourceUrl,
    posterUrl,
    isPreview = false,
    onLoadOriginal,
    onOriginalLoadError,
    loadOriginalRequested = false,
    deferOriginalLoad = false,
    seekRequest,
}) => {
    const { t } = useTranslation();
    const videoRef = useRef<HTMLVideoElement>(null);
    const previewVideoRef = useRef<HTMLVideoElement>(null);
    const originalVideoRef = useRef<HTMLVideoElement>(null);
    const wrapperRef = useRef<HTMLDivElement>(null);
    const controlsRef = useRef<HTMLDivElement>(null);
    const [playing, setPlaying] = useState(false);
    const [volume, setVolume] = useState(initialVolume);
    // Level to come back to when unmuting; `volume === 0` is how mute is stored.
    const preMuteVolumeRef = useRef(initialVolume > 0 ? initialVolume : 1);
    const [controlsVisible, setControlsVisible] = useState(true);
    // The side panel pins the controls open; the caption overlay is independent
    // of the panel and lets the controls auto-hide.
    const [showTranscript, setShowTranscript] = useState(false);
    const [showSubtitles, setShowSubtitles] = useState(false);
    const [currentTime, setCurrentTime] = useState(0);
    const [duration, setDuration] = useState(0);
    const [isNarrowLayout, setIsNarrowLayout] = useState(false);
    // Measured height of the controls overlay so the transcript panel can keep
    // the same 16px gap above the controls as it has to the top edge.
    const [controlsHeight, setControlsHeight] = useState(92);
    const [activeSource, setActiveSource] = useState<'preview' | 'original'>(() => sourceUrl ? 'preview' : 'original');
    const controlsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const onPlayStateChangeRef = useRef(onPlayStateChange);
    const activeSourceRef = useRef<'preview' | 'original'>(sourceUrl ? 'preview' : 'original');
    const originalActivationInProgressRef = useRef(false);
    const surfaceRef = useRef<HTMLDivElement>(null);
    const gestureRef = useRef<SurfaceGestureState>(createGestureState());
    const skipFeedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    // Which seek request has already been honoured, so one request seeks once.
    const appliedSeekRequestRef = useRef<number | null>(null);
    // True while a long press is holding the video at LONG_PRESS_RATE.
    const [speedBoostActive, setSpeedBoostActive] = useState(false);
    // Which side flashed last for the double-tap skip; `id` retriggers the animation.
    const [skipFeedback, setSkipFeedback] = useState<{ direction: 'back' | 'forward'; seconds: number; id: number } | null>(null);
    // User-selected playback rate; the long-press boost temporarily overrides it on the element.
    const [playbackRate, setPlaybackRate] = useState(1);
    const playbackRateRef = useRef(1);
    const [speedMenuOpen, setSpeedMenuOpen] = useState(false);
    const speedMenuRef = useRef<HTMLDivElement>(null);
    // Narrow layouts hide the inline volume slider behind this popover so the
    // transport row never overflows the player.
    const [volumeMenuOpen, setVolumeMenuOpen] = useState(false);
    const volumeMenuRef = useRef<HTMLDivElement>(null);

    const isPhysicalStorage = storageMode === 'FileSystem' || (!storageMode && fileUuid && /^\d+$/.test(fileUuid));

    const isSlimTransport = isNarrowLayout;
    const isFullscreen = useIsFullscreen(() => wrapperRef.current);

    const toggleFullscreen = () => toggleFullscreenFor(wrapperRef.current);

    const resolveUrl = (type: 'content' | 'thumbnail') => {
        if (type === 'content') {
            if (sourceUrl) return sourceUrl;
            if (deferOriginalLoad) return '';
        }
        if (type === 'thumbnail' && posterUrl) return posterUrl;
        if (type === 'thumbnail' && isPhysicalStorage) return '';
        return type === 'thumbnail'
            ? buildThumbnailUrl(fileUuid, shareToken)
            : buildContentUrl(fileUuid, shareToken);
    };

    const previewContentUrl = sourceUrl?.trim() || '';
    const resolvedOriginalContentUrl = originalSourceUrl?.trim() || (!sourceUrl ? resolveUrl('content') : '');

    useEffect(() => {
        const nextSource: 'preview' | 'original' = previewContentUrl ? 'preview' : 'original';
        activeSourceRef.current = nextSource;
        setActiveSource(nextSource);
        videoRef.current = nextSource === 'preview' ? previewVideoRef.current : originalVideoRef.current;
        originalActivationInProgressRef.current = false;
        setPlaying(false);
        setCurrentTime(0);
        setDuration(0);
    }, [fileUuid, previewContentUrl, resolvedOriginalContentUrl, shareToken]);

    useEffect(() => {
        activeSourceRef.current = activeSource;
        videoRef.current = activeSource === 'preview' ? previewVideoRef.current : originalVideoRef.current;
    }, [activeSource]);

    const togglePlay = () => {
        if (!videoRef.current) return;
        if (videoRef.current.paused) {
            videoRef.current.play();
        } else {
            videoRef.current.pause();
        }
    };

    const formatTime = (seconds: number) => {
        const m = Math.floor(seconds / 60);
        const s = Math.floor(seconds % 60);
        return `${m}:${s.toString().padStart(2, '0')}`;
    };

    const clearControlsTimer = () => {
        if (controlsTimerRef.current) {
            clearTimeout(controlsTimerRef.current);
            controlsTimerRef.current = null;
        }
    };

    const scheduleControlsHide = () => {
        clearControlsTimer();
        controlsTimerRef.current = setTimeout(() => setControlsVisible(false), 2000);
    };

    const showControls = () => {
        setControlsVisible(true);
        clearControlsTimer();
        if (showTranscript) return;
        scheduleControlsHide();
    };

    const toggleTranscript = () => {
        setControlsVisible(true);
        clearControlsTimer();
        const next = !showTranscript;
        setShowTranscript(next);
        if (!next) {
            scheduleControlsHide();
        }
    };

    const handleTranscriptClose = () => {
        if (!showTranscript) return;
        toggleTranscript();
    };

    const handleTranscriptSeek = (seconds: number) => {
        const video = videoRef.current;
        if (!video) return;
        const nextTime = Math.max(0, seconds);
        video.currentTime = nextTime;
        setCurrentTime(nextTime);
    };

    const skipBy = (deltaSeconds: number) => {
        const video = videoRef.current;
        if (!video) return;
        const maxTime = Number.isFinite(video.duration) ? video.duration : Number.POSITIVE_INFINITY;
        const nextTime = Math.min(maxTime, Math.max(0, video.currentTime + deltaSeconds));
        video.currentTime = nextTime;
        setCurrentTime(nextTime);
        if (skipFeedbackTimerRef.current) clearTimeout(skipFeedbackTimerRef.current);
        setSkipFeedback({
            direction: deltaSeconds < 0 ? 'back' : 'forward',
            seconds: Math.round(Math.abs(deltaSeconds)),
            id: Date.now(),
        });
        skipFeedbackTimerRef.current = setTimeout(() => {
            skipFeedbackTimerRef.current = null;
            setSkipFeedback(null);
        }, SKIP_FEEDBACK_MS);
        showControls();
    };

    // Digit keys / Home / End seek to a fraction of the timeline.
    const seekToFraction = (fraction: number) => {
        const video = videoRef.current;
        if (!video || !Number.isFinite(video.duration) || video.duration <= 0) return;
        const nextTime = Math.min(video.duration, Math.max(0, video.duration * fraction));
        video.currentTime = nextTime;
        setCurrentTime(nextTime);
        showControls();
    };

    // `,` / `.` nudge by a single frame; YouTube only steps while paused, so pause first.
    const stepFrame = (direction: -1 | 1) => {
        const video = videoRef.current;
        if (!video) return;
        if (!video.paused) video.pause();
        const maxTime = Number.isFinite(video.duration) ? video.duration : Number.POSITIVE_INFINITY;
        const nextTime = Math.min(maxTime, Math.max(0, video.currentTime + direction * FRAME_STEP_SECONDS));
        video.currentTime = nextTime;
        setCurrentTime(nextTime);
    };

    const clearLongPressTimer = () => {
        const gesture = gestureRef.current;
        if (gesture.longPressTimer) {
            clearTimeout(gesture.longPressTimer);
            gesture.longPressTimer = null;
        }
    };

    const clearSingleTapTimer = () => {
        const gesture = gestureRef.current;
        if (gesture.singleTapTimer) {
            clearTimeout(gesture.singleTapTimer);
            gesture.singleTapTimer = null;
        }
    };

    const detachReleaseListeners = () => {
        const gesture = gestureRef.current;
        gesture.detachRelease?.();
        gesture.detachRelease = null;
    };

    const beginSpeedBoost = () => {
        const video = videoRef.current;
        const gesture = gestureRef.current;
        if (!video || gesture.longPressActive) return;
        gesture.longPressActive = true;
        gesture.previousRate = playbackRateRef.current;
        gesture.resumePaused = video.paused;
        video.playbackRate = LONG_PRESS_RATE;
        if (video.paused) {
            void video.play().catch(() => {
                // Autoplay restrictions may block this; the rate still applies once the user plays.
            });
        }
        setSpeedBoostActive(true);
        setControlsVisible(true);
        clearControlsTimer();
    };

    const endSpeedBoost = () => {
        const gesture = gestureRef.current;
        if (!gesture.longPressActive) return;
        gesture.longPressActive = false;
        // Restore on both elements: the press may have spanned a preview -> original switch.
        for (const video of [previewVideoRef.current, originalVideoRef.current]) {
            if (!video) continue;
            video.playbackRate = gesture.previousRate;
        }
        const live = videoRef.current;
        if (live && gesture.resumePaused && !live.paused) {
            live.pause();
        }
        setSpeedBoostActive(false);
        showControls();
    };

    const handleTouchTap = (clientX: number, clientY: number) => {
        const gesture = gestureRef.current;
        const now = Date.now();
        const withinWindow = now - gesture.lastTapAt < DOUBLE_TAP_MS;
        const nearLastTap = Math.hypot(clientX - gesture.lastTapX, clientY - gesture.lastTapY) < DOUBLE_TAP_DISTANCE_PX;
        const secondTap = withinWindow && nearLastTap && (gesture.singleTapTimer !== null || gesture.lastTapWasSkip);

        gesture.lastTapAt = now;
        gesture.lastTapX = clientX;
        gesture.lastTapY = clientY;

        if (secondTap) {
            // Double tap: cancel the pending play toggle and skip on the tapped half.
            // Further taps inside the window keep chaining skips.
            clearSingleTapTimer();
            gesture.lastTapWasSkip = true;
            const surface = surfaceRef.current;
            const rect = surface?.getBoundingClientRect();
            const forward = rect ? clientX - rect.left > rect.width / 2 : true;
            skipBy(forward ? SKIP_SECONDS : -SKIP_SECONDS);
            return;
        }

        gesture.lastTapWasSkip = false;
        clearSingleTapTimer();
        // Defer the play toggle so a second tap can turn this into a skip instead.
        gesture.singleTapTimer = setTimeout(() => {
            gesture.singleTapTimer = null;
            togglePlay();
        }, DOUBLE_TAP_MS);
    };

    // Ends the current press. `released` distinguishes a deliberate lift (tap / boost end)
    // from a cancellation (scroll takeover, window blur) which never counts as a tap.
    const finishPress = (released: boolean, clientX: number, clientY: number) => {
        const gesture = gestureRef.current;
        if (gesture.pointerId === null) return;
        gesture.pointerId = null;
        detachReleaseListeners();
        clearLongPressTimer();
        if (gesture.longPressActive) {
            endSpeedBoost();
            return;
        }
        if (!released || gesture.moved) return;
        if (gesture.pointerType === 'touch') {
            handleTouchTap(clientX, clientY);
        } else {
            togglePlay();
        }
    };

    const handleSurfacePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        // Touching the video hands the shortcut keys to the player.
        wrapperRef.current?.focus({ preventScroll: true });
        const gesture = gestureRef.current;
        if (gesture.pointerId !== null) return; // a press is already in flight (multi-touch)
        gesture.pointerId = event.pointerId;
        gesture.pointerType = event.pointerType;
        gesture.startX = event.clientX;
        gesture.startY = event.clientY;
        gesture.moved = false;

        // Listen on window with native listeners rather than pointer capture: capture on
        // touch pointers can swallow the release in some engines, and window listeners keep
        // working when the finger leaves the surface or the element re-renders.
        const pointerId = event.pointerId;
        const onPointerMove = (moveEvent: PointerEvent) => {
            if (moveEvent.pointerId !== pointerId || gesture.moved) return;
            if (Math.hypot(moveEvent.clientX - gesture.startX, moveEvent.clientY - gesture.startY) > TAP_MOVE_TOLERANCE_PX) {
                gesture.moved = true;
                // Drifting before the hold fires means a scroll/drag, not a press.
                if (!gesture.longPressActive) clearLongPressTimer();
            }
        };
        const onPointerUp = (upEvent: PointerEvent) => {
            if (upEvent.pointerId !== pointerId) return;
            finishPress(true, upEvent.clientX, upEvent.clientY);
        };
        const onPointerCancel = (cancelEvent: PointerEvent) => {
            if (cancelEvent.pointerId !== pointerId) return;
            finishPress(false, cancelEvent.clientX, cancelEvent.clientY);
        };
        // Fallbacks for engines that drop pointerup after a long touch hold.
        const onTouchEnd = (touchEvent: TouchEvent) => {
            const touch = touchEvent.changedTouches[0];
            finishPress(true, touch?.clientX ?? gesture.startX, touch?.clientY ?? gesture.startY);
        };
        const onTouchCancel = () => finishPress(false, gesture.startX, gesture.startY);
        const onMouseUp = (mouseEvent: MouseEvent) => finishPress(true, mouseEvent.clientX, mouseEvent.clientY);
        const onBlur = () => finishPress(false, gesture.startX, gesture.startY);

        window.addEventListener('pointermove', onPointerMove);
        window.addEventListener('pointerup', onPointerUp);
        window.addEventListener('pointercancel', onPointerCancel);
        window.addEventListener('touchend', onTouchEnd);
        window.addEventListener('touchcancel', onTouchCancel);
        window.addEventListener('mouseup', onMouseUp);
        window.addEventListener('blur', onBlur);
        gesture.detachRelease = () => {
            window.removeEventListener('pointermove', onPointerMove);
            window.removeEventListener('pointerup', onPointerUp);
            window.removeEventListener('pointercancel', onPointerCancel);
            window.removeEventListener('touchend', onTouchEnd);
            window.removeEventListener('touchcancel', onTouchCancel);
            window.removeEventListener('mouseup', onMouseUp);
            window.removeEventListener('blur', onBlur);
        };

        clearLongPressTimer();
        gesture.longPressTimer = setTimeout(() => {
            gesture.longPressTimer = null;
            beginSpeedBoost();
        }, LONG_PRESS_MS);
    };

    const handleSurfaceContextMenu = (event: React.MouseEvent<HTMLDivElement>) => {
        // Suppress the native long-press menu on touch devices; keep right-click on desktop.
        const gesture = gestureRef.current;
        if (gesture.pointerType === 'touch' || gesture.longPressActive) {
            event.preventDefault();
        }
    };

    const selectPlaybackRate = (rate: number) => {
        setPlaybackRate(rate);
        setSpeedMenuOpen(false);
        if (!gestureRef.current.longPressActive) {
            for (const video of [previewVideoRef.current, originalVideoRef.current]) {
                if (video) video.playbackRate = rate;
            }
        }
        showControls();
    };

    // `Shift+,` / `Shift+.` walk the same list the speed menu offers.
    const stepPlaybackRate = (direction: -1 | 1) => {
        const nextRate = nextPlaybackRate(playbackRate, direction);
        if (nextRate !== playbackRate) selectPlaybackRate(nextRate);
    };

    const toggleSpeedMenu = () => {
        setControlsVisible(true);
        clearControlsTimer();
        setVolumeMenuOpen(false);
        setSpeedMenuOpen((open) => {
            if (open && !showTranscript) scheduleControlsHide();
            return !open;
        });
    };

    const toggleMute = () => {
        if (!videoRef.current) return;
        if (volume === 0) {
            applyVolume(preMuteVolumeRef.current > 0 ? preMuteVolumeRef.current : 1);
        } else {
            preMuteVolumeRef.current = volume;
            applyVolume(0);
        }
        showControls();
    };

    const toggleVolumeMenu = () => {
        setControlsVisible(true);
        clearControlsTimer();
        setSpeedMenuOpen(false);
        setVolumeMenuOpen((open) => {
            if (open && !showTranscript) scheduleControlsHide();
            return !open;
        });
    };

    const applyVolume = (v: number) => {
        setVolume(v);
        if (v > 0) preMuteVolumeRef.current = v;
        // Both elements: the level has to survive a preview -> original switch.
        // `muted` is driven by the `volume === 0` props on the elements.
        for (const video of [previewVideoRef.current, originalVideoRef.current]) {
            if (video) video.volume = v;
        }
        onVolumeChange?.(v);
    };

    const handleVideoError = () => {
        if (previewContentUrl && onLoadOriginal && !loadOriginalRequested) {
            onLoadOriginal?.();
        }
    };

    const syncPlaybackState = (nextPlaying: boolean) => {
        setPlaying(nextPlaying);
        onPlayStateChangeRef.current?.(nextPlaying);
    };

    const isOriginalSourceRequested = Boolean(loadOriginalRequested && previewContentUrl && resolvedOriginalContentUrl);

    const activateOriginalSource = async () => {
        if (!originalVideoRef.current || originalActivationInProgressRef.current || activeSourceRef.current === 'original') {
            return;
        }

        const previewVideo = previewVideoRef.current;
        const originalVideo = originalVideoRef.current;
        if (!originalVideo) return;

        originalActivationInProgressRef.current = true;
        setControlsVisible(true);
        clearControlsTimer();

        try {
            const nextTime = previewVideo?.currentTime ?? currentTime;
            const wasPlaying = previewVideo ? !previewVideo.paused : playing;
            const nextVolume = previewVideo?.volume ?? volume;
            const nextMuted = previewVideo?.muted ?? nextVolume === 0;
            const nextRate = gestureRef.current.longPressActive ? LONG_PRESS_RATE : playbackRateRef.current;

            try {
                originalVideo.currentTime = Number.isFinite(originalVideo.duration)
                    ? Math.min(nextTime, originalVideo.duration)
                    : nextTime;
            } catch {
                // Best effort; some browsers need a metadata tick before seeking.
            }
            originalVideo.playbackRate = nextRate;
            originalVideo.volume = nextVolume;
            originalVideo.muted = true;

            if (wasPlaying) {
                try {
                    await originalVideo.play();
                } catch {
                    originalActivationInProgressRef.current = false;
                    onOriginalLoadError?.();
                    return;
                }
            }

            if (previewVideo && !previewVideo.paused) {
                previewVideo.pause();
            }

            originalVideo.muted = nextMuted;
            activeSourceRef.current = 'original';
            setActiveSource('original');
            videoRef.current = originalVideo;
            setCurrentTime(originalVideo.currentTime || nextTime);
            if (Number.isFinite(originalVideo.duration)) {
                setDuration(originalVideo.duration);
            }
            syncPlaybackState(wasPlaying);
        } finally {
            originalActivationInProgressRef.current = false;
        }
    };

    useEffect(() => {
        onPlayStateChangeRef.current = onPlayStateChange;
    }, [onPlayStateChange]);

    useEffect(() => {
        clearControlsTimer();
    }, [activeSource, fileUuid, loadOriginalRequested, originalSourceUrl, shareToken, sourceUrl]);

    useEffect(() => () => {
        clearControlsTimer();
        clearLongPressTimer();
        clearSingleTapTimer();
        detachReleaseListeners();
        if (skipFeedbackTimerRef.current) clearTimeout(skipFeedbackTimerRef.current);
    }, []);

    useEffect(() => {
        // A new file discards any in-flight gesture so a stale timer can't toggle the new video.
        clearLongPressTimer();
        clearSingleTapTimer();
        detachReleaseListeners();
        gestureRef.current = createGestureState();
        setSpeedBoostActive(false);
        setSkipFeedback(null);
        setSpeedMenuOpen(false);
    }, [fileUuid]);

    useEffect(() => {
        playbackRateRef.current = playbackRate;
    }, [playbackRate]);

    // Arm the shortcut keys as soon as a video opens, and keep them armed when
    // the overlay swaps in the next file.
    useEffect(() => {
        focusMediaPlayerRoot(wrapperRef.current);
    }, [fileUuid]);

    useEffect(() => {
        // Newly mounted / switched elements start at full volume, which would
        // otherwise play louder than the slider claims until the user touches it.
        for (const video of [previewVideoRef.current, originalVideoRef.current]) {
            if (video && video.volume !== volume) video.volume = volume;
        }
    }, [activeSource, fileUuid, isOriginalSourceRequested, volume]);

    useEffect(() => {
        // Newly mounted / switched elements start at 1x; re-apply the chosen rate.
        if (gestureRef.current.longPressActive) return;
        for (const video of [previewVideoRef.current, originalVideoRef.current]) {
            if (video && video.playbackRate !== playbackRate) video.playbackRate = playbackRate;
        }
    }, [activeSource, fileUuid, playbackRate, isOriginalSourceRequested]);

    useEffect(() => {
        if (!speedMenuOpen) return;
        const handleOutside = (event: MouseEvent | TouchEvent) => {
            const target = event.target as Node | null;
            if (speedMenuRef.current && target && speedMenuRef.current.contains(target)) return;
            setSpeedMenuOpen(false);
        };
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') setSpeedMenuOpen(false);
        };
        document.addEventListener('mousedown', handleOutside);
        document.addEventListener('touchstart', handleOutside);
        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('mousedown', handleOutside);
            document.removeEventListener('touchstart', handleOutside);
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, [speedMenuOpen]);

    useEffect(() => {
        if (!volumeMenuOpen) return;
        const handleOutside = (event: MouseEvent | TouchEvent) => {
            const target = event.target as Node | null;
            if (volumeMenuRef.current && target && volumeMenuRef.current.contains(target)) return;
            setVolumeMenuOpen(false);
        };
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') setVolumeMenuOpen(false);
        };
        document.addEventListener('mousedown', handleOutside);
        document.addEventListener('touchstart', handleOutside);
        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('mousedown', handleOutside);
            document.removeEventListener('touchstart', handleOutside);
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, [volumeMenuOpen]);

    // The popover only exists in the slim transport; drop it when the player widens.
    useEffect(() => {
        if (!isSlimTransport) setVolumeMenuOpen(false);
    }, [isSlimTransport]);

    useEffect(() => {
        const video = videoRef.current;
        if (!video) return;
        const source = activeSourceRef.current;

        const onPlay = () => {
            if (source !== activeSourceRef.current) return;
            syncPlaybackState(true);
        };
        const onPause = () => {
            if (source !== activeSourceRef.current) return;
            if (source === 'preview' && originalActivationInProgressRef.current) return;
            syncPlaybackState(false);
        };
        const onTimeUpdate = () => setCurrentTime(video.currentTime);
        const onDurationChange = () => setDuration(video.duration);

        video.addEventListener('play', onPlay);
        video.addEventListener('pause', onPause);
        video.addEventListener('timeupdate', onTimeUpdate);
        video.addEventListener('durationchange', onDurationChange);

        return () => {
            video.removeEventListener('play', onPlay);
            video.removeEventListener('pause', onPause);
            video.removeEventListener('timeupdate', onTimeUpdate);
            video.removeEventListener('durationchange', onDurationChange);
        };
    }, [activeSource]);

    useEffect(() => {
        const video = videoRef.current;
        if (!seekRequest) {
            // Nothing outstanding: forget what was honoured, so the same
            // offset asked for again later is a new request.
            appliedSeekRequestRef.current = null;
            return undefined;
        }
        if (!video) return undefined;
        // One request, one seek. `activeSource` is in the deps because the
        // element the seek lands on changes with it, but switching to the
        // original is NOT a reason to seek again: `activateOriginalSource`
        // already carries the position the viewer is actually at across, and
        // re-running here would throw them back to the search hit.
        if (appliedSeekRequestRef.current === seekRequest.requestId) return undefined;

        const seek = () => {
            // Marked here rather than above so a re-run that happens BEFORE
            // metadata arrives still gets to attach its listener to the new
            // element; only a seek that actually landed counts as honoured.
            appliedSeekRequestRef.current = seekRequest.requestId;
            const nextTime = Math.max(0, seekRequest.seconds);
            video.currentTime = Number.isFinite(video.duration)
                ? Math.min(nextTime, video.duration)
                : nextTime;
            setCurrentTime(video.currentTime);
            setControlsVisible(true);
        };

        if (video.readyState >= HTMLMediaElement.HAVE_METADATA) {
            seek();
            return undefined;
        }

        video.addEventListener('loadedmetadata', seek, { once: true });
        return () => video.removeEventListener('loadedmetadata', seek);
    }, [activeSource, seekRequest]);

    useLayoutEffect(() => {
        const element = wrapperRef.current;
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

    useLayoutEffect(() => {
        const element = controlsRef.current;
        if (!element) return;
        const update = () => {
            const height = element.getBoundingClientRect().height;
            if (height > 0) setControlsHeight(Math.round(height));
        };
        update();
        if (typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(update);
        observer.observe(element);
        return () => observer.disconnect();
    }, [isSlimTransport]);

    const transcriptEdgeGap = 16;

    // YouTube-compatible keys, live only while the player root holds focus.
    // ArrowLeft / ArrowRight are deliberately not among them -- see
    // mediaShortcuts.ts -- so the preview keeps them for file navigation.
    const handleShortcutKey = (event: React.KeyboardEvent<HTMLDivElement>) => handleMediaShortcutKey(event, {
        togglePlay,
        seekBy: skipBy,
        seekToFraction,
        stepFrame,
        adjustVolume: (delta) => applyVolume(Math.min(1, Math.max(0, volume + delta))),
        toggleMute,
        toggleFullscreen,
        toggleTranscript,
        toggleSubtitles: () => setShowSubtitles((visible) => !visible),
        stepPlaybackRate,
        onHandled: showControls,
    });

    return (
        <div
            ref={wrapperRef}
            {...MEDIA_SHORTCUT_ROOT_PROPS}
            // `.vw-stage` owns the ground, the clipping and the positioning
            // context every overlay below is anchored to. The spread already
            // carries a className (`no-preview-key-nav`, which is what tells the
            // shortcut dispatcher to leave Space and the volume keys to us), so
            // the stage is joined onto it rather than replacing it.
            className={`${MEDIA_SHORTCUT_ROOT_PROPS.className} vw-stage`}
            onKeyDown={handleShortcutKey}
            onMouseMove={showControls}
            onTouchStart={showControls}
            // no-outline: focusable only to receive media keys; the transport bar shows the state
            style={{ width: '100%', height: '100%', outline: 'none' }}
        >
            <PreviewSourceMenu
                visible={isPreview && Boolean(onLoadOriginal) && !loadOriginalRequested}
                onLoadOriginal={onLoadOriginal || (() => {})}
            />

            <div
                ref={surfaceRef}
                onPointerDown={handleSurfacePointerDown}
                onContextMenu={handleSurfaceContextMenu}
                style={{
                    position: 'absolute',
                    inset: 0,
                    overflow: 'hidden',
                    // `manipulation` disables browser double-tap zoom so our double tap wins.
                    touchAction: 'manipulation',
                    userSelect: 'none',
                    WebkitUserSelect: 'none',
                    WebkitTouchCallout: 'none',
                }}
            >
                {previewContentUrl ? (
                    <video
                        ref={previewVideoRef}
                        src={previewContentUrl || undefined}
                        poster={resolveUrl('thumbnail')}
                        playsInline
                        preload="metadata"
                        muted={volume === 0}
                        onError={handleVideoError}
                        title={filename}
                        style={{
                            position: 'absolute',
                            inset: 0,
                            width: '100%',
                            height: '100%',
                            objectFit: 'contain',
                            opacity: activeSource === 'preview' ? 1 : 0,
                            transition: 'opacity var(--duration-base) var(--ease-standard)',
                            pointerEvents: activeSource === 'preview' ? 'auto' : 'none',
                        }}
                    />
                ) : null}

                {(isOriginalSourceRequested || !previewContentUrl || activeSource === 'original') && (
                    <video
                        ref={originalVideoRef}
                        src={resolvedOriginalContentUrl || undefined}
                        poster={resolveUrl('thumbnail')}
                        playsInline
                        preload={isOriginalSourceRequested || !previewContentUrl ? 'auto' : 'metadata'}
                        muted={volume === 0 || activeSource !== 'original'}
                        onCanPlay={() => {
                            if (isOriginalSourceRequested && activeSourceRef.current !== 'original') {
                                void activateOriginalSource();
                            }
                        }}
                        onError={() => {
                            if (isOriginalSourceRequested) {
                                onOriginalLoadError?.();
                            }
                        }}
                        title={filename}
                        style={{
                            position: 'absolute',
                            inset: 0,
                            width: '100%',
                            height: '100%',
                            objectFit: 'contain',
                            opacity: activeSource === 'original' ? 1 : 0,
                            transition: 'opacity var(--duration-base) var(--ease-standard)',
                            pointerEvents: activeSource === 'original' ? 'auto' : 'none',
                        }}
                    />
                )}

                {isOriginalSourceRequested && activeSource !== 'original' && (
                    <div
                        style={{
                            position: 'absolute',
                            inset: 0,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            // Deliberately not a `.status-pane`: `--filled` is chrome and
                            // `--on-media` is opaque, and this one has to stay translucent -
                            // its whole job is to say "still loading" while the frame that IS
                            // already there reads through it. `--on-media-dim` is the token for
                            // that wash, fixed in every theme because the picture behind it is.
                            background: 'var(--on-media-dim)',
                            backdropFilter: 'blur(2px)',
                            pointerEvents: 'none',
                            zIndex: 2,
                        }}
                        >
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 'var(--space-5)', color: 'var(--on-media-text)' }}>
                            <motion.div animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 1.1, ease: 'linear' }}>
                                <Loader2 size={28} />
                            </motion.div>
                            <span style={{ fontSize: 'var(--text-2)', letterSpacing: '0.02em', color: 'var(--on-media-text-muted)' }}>
                                {t('preview.loadingOriginal', 'Loading original')}
                            </span>
                        </div>
                    </div>
                )}
            </div>

            {/* Long-press speed badge */}
            <div
                aria-live="polite"
                className="vw-plate"
                // Placed inline rather than with a `.vw-plate--*` modifier: there is
                // no top-centre variant, and the offset is animated here anyway.
                style={{
                    position: 'absolute',
                    top: 16,
                    left: '50%',
                    transform: `translateX(-50%) translateY(${speedBoostActive ? 0 : -6}px)`,
                    opacity: speedBoostActive ? 1 : 0,
                    transition: 'opacity var(--duration-fast) var(--ease-standard), transform var(--duration-fast) var(--ease-standard)',
                    pointerEvents: 'none',
                    zIndex: 12,
                    gap: 'var(--space-3)',
                    padding: 'var(--space-3) var(--space-5)',
                    borderRadius: 'var(--radius-pill)',
                    fontSize: 'var(--text-3)',
                    fontWeight: 'var(--weight-semibold)',
                    letterSpacing: '0.02em',
                }}
            >
                <FastForward size={16} fill="currentColor" />
                <span>{formatPlaybackRate(LONG_PRESS_RATE)}</span>
            </div>

            {/* Double-tap skip feedback */}
            {skipFeedback && (
                <motion.div
                    key={skipFeedback.id}
                    initial={{ opacity: 0, scale: 0.8 }}
                    animate={{ opacity: [0, 1, 1, 0], scale: [0.8, 1, 1, 1.05] }}
                    transition={{ duration: SKIP_FEEDBACK_MS / 1000, times: [0, 0.2, 0.7, 1], ease: 'easeOut' }}
                    className="vw-plate"
                    style={{
                        position: 'absolute',
                        top: '50%',
                        [skipFeedback.direction === 'back' ? 'left' : 'right']: '18%',
                        // framer-motion owns `transform` for the scale animation, so center via margin.
                        marginTop: -36,
                        width: 72,
                        height: 72,
                        borderRadius: '50%',
                        padding: 0,
                        // A plate stacked rather than laid out in a row: icon over caption.
                        flexDirection: 'column',
                        justifyContent: 'center',
                        gap: 'var(--space-1)',
                        pointerEvents: 'none',
                        zIndex: 12,
                    }}
                >
                    {skipFeedback.direction === 'back' ? <RotateCcw size={22} /> : <RotateCw size={22} />}
                    <span style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)' }}>
                        {skipFeedback.direction === 'back' ? `-${skipFeedback.seconds}s` : `+${skipFeedback.seconds}s`}
                    </span>
                </motion.div>
            )}

            {/* Controls Overlay */}
            <div ref={controlsRef} className="vw-media-scrim" style={{
                position: 'absolute', bottom: 0, left: 0, right: 0,
                padding: isSlimTransport ? 'var(--space-5)' : 'var(--space-7)',
                opacity: (controlsVisible || showTranscript || speedMenuOpen || volumeMenuOpen) ? 1 : 0,
                transition: 'opacity var(--duration-slow) var(--ease-standard)',
                pointerEvents: (controlsVisible || showTranscript || speedMenuOpen || volumeMenuOpen) ? 'auto' : 'none',
                display: 'flex', flexDirection: 'column', gap: 'var(--space-4)'
            }}>
                {/* Seek Bar */}
                <input
                    type="range"
                    min="0"
                    max={duration || 100}
                    step="0.1"
                    value={currentTime}
                    onChange={(e) => {
                        if (videoRef.current) videoRef.current.currentTime = parseFloat(e.target.value);
                    }}
                    // On the scrim, over the frame: `--accent-primary` inverts to a dark
                    // indigo in the light theme, which is what `--on-media-accent` exists
                    // for. The unfilled half is the browser's own.
                    style={{ width: '100%', accentColor: 'var(--on-media-accent)', height: '4px', cursor: 'pointer' }}
                />

                <div style={{ display: 'flex', alignItems: 'center', gap: isSlimTransport ? 'var(--space-3)' : 'var(--space-6)', minWidth: 0 }}>
                    <button onClick={togglePlay} className="vw-media-btn">
                        {playing ? <Pause size={24} /> : <Play size={24} fill="currentColor" />}
                    </button>

                    <div style={{
                        fontSize: isSlimTransport ? 'var(--text-2)' : 'var(--text-3)',
                        color: 'var(--on-media-text)',
                        fontFamily: 'monospace',
                        minWidth: isSlimTransport ? 0 : '100px',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                    }}>
                        {formatTime(currentTime)} / {formatTime(duration)}
                    </div>

                    <div style={{ flex: 1 }} />

                    <button
                        onClick={toggleTranscript}
                        aria-label={showTranscript ? t('preview.transcriptHide', 'Hide transcript') : t('preview.transcriptShow', 'Show transcript')}
                        title={showTranscript ? t('preview.transcriptHide', 'Hide transcript') : t('preview.transcriptShow', 'Show transcript')}
                        className={`vw-media-btn${showTranscript ? ' is-active' : ''}`}
                        style={{
                            // Framed, unlike the transport's bare glyph buttons, so the two
                            // toggles that hold a state read as a pair. `.vw-media-btn` is
                            // borderless by default because most of its call sites already sit
                            // inside a plate; the "on" state is the class's accent colour, the
                            // fill this used to carry cannot be inlined without making the
                            // class's own hover inert.
                            border: '1px solid var(--on-media-border)',
                            borderRadius: 'var(--radius-2)',
                            padding: isSlimTransport ? 'var(--space-3)' : 'var(--space-4)',
                        }}
                    >
                        <FileText size={18} />
                    </button>

                    {/* Playback speed */}
                    <div ref={speedMenuRef} style={{ position: 'relative', flexShrink: 0 }}>
                        <button
                            type="button"
                            onClick={toggleSpeedMenu}
                            aria-haspopup="menu"
                            aria-expanded={speedMenuOpen}
                            aria-label={t('preview.playbackSpeed', 'Playback speed')}
                            title={t('preview.playbackSpeed', 'Playback speed')}
                            className={`vw-media-btn${playbackRate !== 1 ? ' is-active' : ''}`}
                            style={{
                                border: '1px solid var(--on-media-border)',
                                borderRadius: 'var(--radius-2)',
                                padding: isSlimTransport ? 'var(--space-3)' : 'var(--space-4)',
                                gap: isSlimTransport ? 'var(--space-2)' : 'var(--space-3)',
                            }}
                        >
                            <Gauge size={18} />
                            <span style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', fontVariantNumeric: 'tabular-nums', minWidth: isSlimTransport ? 0 : 34 }}>
                                {formatPlaybackRate(playbackRate)}
                            </span>
                        </button>

                        {speedMenuOpen && (
                            <div
                                role="menu"
                                aria-label={t('preview.playbackSpeed', 'Playback speed')}
                                className="vw-plate vw-plate--menu"
                                style={{
                                    position: 'absolute',
                                    bottom: 'calc(100% + 8px)',
                                    right: 0,
                                    // A plate is a row by default; a menu is a stack of rows,
                                    // each of which brings its own padding.
                                    flexDirection: 'column',
                                    alignItems: 'stretch',
                                    gap: 0,
                                    minWidth: '160px',
                                    padding: 'var(--space-3)',
                                    zIndex: 30,
                                }}
                            >
                                <div className="vw-plate-dim" style={{ padding: 'var(--space-3) var(--space-5) var(--space-4)', fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', letterSpacing: '0.04em', textTransform: 'uppercase' }}>
                                    {t('preview.playbackSpeed', 'Playback speed')}
                                </div>
                                {PLAYBACK_RATE_OPTIONS.map((rate) => {
                                    const selected = rate === playbackRate;
                                    return (
                                        <button
                                            className={`vw-media-menu-row${selected ? ' is-selected' : ''}`}
                                            key={rate}
                                            type="button"
                                            role="menuitemradio"
                                            aria-checked={selected}
                                            onClick={() => selectPlaybackRate(rate)}
                                            style={{
                                                justifyContent: 'space-between',
                                                fontVariantNumeric: 'tabular-nums',
                                            }}
                                        >
                                            <span>{rate === 1 ? t('preview.playbackSpeedNormal', 'Normal') : formatPlaybackRate(rate)}</span>
                                            {selected && <Check size={16} />}
                                        </button>
                                    );
                                })}
                            </div>
                        )}
                    </div>

                    {/* Volume */}
                    <div
                        ref={volumeMenuRef}
                        style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: 'var(--space-4)', flexShrink: 0 }}
                    >
                        <button
                            type="button"
                            onClick={isSlimTransport ? toggleVolumeMenu : toggleMute}
                            aria-haspopup={isSlimTransport ? 'dialog' : undefined}
                            aria-expanded={isSlimTransport ? volumeMenuOpen : undefined}
                            aria-label={isSlimTransport
                                ? t('preview.volume', 'Volume')
                                : (volume === 0 ? t('preview.unmute', 'Unmute') : t('preview.mute', 'Mute'))}
                            title={isSlimTransport
                                ? t('preview.volume', 'Volume')
                                : (volume === 0 ? t('preview.unmute', 'Unmute') : t('preview.mute', 'Mute'))}
                            // The open popover used to be signalled by a fill, which an inline
                            // `background` would now take away from the class's hover; the
                            // accent colour of `.is-active` says the same thing.
                            className={`vw-media-btn${volumeMenuOpen ? ' is-active' : ''}`}
                        >
                            {volume === 0 ? <VolumeX size={20} /> : <Volume2 size={20} />}
                        </button>

                        {!isSlimTransport && (
                            <input
                                type="range"
                                min="0"
                                max="1"
                                step="0.01"
                                value={volume}
                                aria-label={t('preview.volume', 'Volume')}
                                onChange={(e) => applyVolume(parseFloat(e.target.value))}
                                style={{ width: '80px', accentColor: 'var(--on-media-text)', height: '4px', cursor: 'pointer' }}
                            />
                        )}

                        {isSlimTransport && volumeMenuOpen && (
                            <div
                                role="dialog"
                                aria-label={t('preview.volume', 'Volume')}
                                className="vw-plate vw-plate--menu"
                                style={{
                                    position: 'absolute',
                                    bottom: 'calc(100% + 8px)',
                                    right: 0,
                                    zIndex: 30,
                                }}
                            >
                                <button
                                    type="button"
                                    onClick={toggleMute}
                                    aria-label={volume === 0 ? t('preview.unmute', 'Unmute') : t('preview.mute', 'Mute')}
                                    title={volume === 0 ? t('preview.unmute', 'Unmute') : t('preview.mute', 'Mute')}
                                    className="vw-media-btn"
                                >
                                    {volume === 0 ? <VolumeX size={18} /> : <Volume2 size={18} />}
                                </button>
                                <input
                                    type="range"
                                    min="0"
                                    max="1"
                                    step="0.01"
                                    value={volume}
                                    aria-label={t('preview.volume', 'Volume')}
                                    autoFocus
                                    onChange={(e) => applyVolume(parseFloat(e.target.value))}
                                    style={{ width: '120px', accentColor: 'var(--on-media-text)', height: '4px', cursor: 'pointer' }}
                                />
                            </div>
                        )}
                    </div>

                    <button
                        onClick={toggleFullscreen}
                        aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
                        title={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
                        className="vw-media-btn"
                    >
                        {isFullscreen ? <Minimize2 size={20} /> : <Maximize size={20} />}
                    </button>
                </div>
            </div>

            <TranscriptPanel
                open={showTranscript}
                subtitles={showSubtitles}
                onSubtitlesChange={setShowSubtitles}
                fileUuid={fileUuid}
                filename={filename}
                currentTime={currentTime}
                onSeek={handleTranscriptSeek}
                onClose={handleTranscriptClose}
                shareToken={shareToken}
                variant="video"
                placement="right"
                compact={isSlimTransport}
                subtitleStyle={{
                    // Sit just above the controls while they are shown, then drop
                    // toward the bottom edge once they fade out.
                    bottom: controlsVisible ? controlsHeight + 8 : 28,
                    transition: 'bottom var(--duration-slow) var(--ease-standard)',
                    zIndex: 15,
                }}
                style={{
                    position: 'absolute',
                    top: transcriptEdgeGap,
                    right: transcriptEdgeGap,
                    // Same breathing room above the controls as at the top edge.
                    bottom: controlsHeight + transcriptEdgeGap,
                    width: `min(380px, calc(100% - ${transcriptEdgeGap * 2}px))`,
                    zIndex: 20,
                }}
            />
        </div>
    );
};

export default VideoPlayer;
