import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Play, Pause, Volume2, VolumeX, Maximize, Minimize2, FileText } from 'lucide-react';
import PreviewSourceMenu from '../Common/PreviewSourceMenu';
import TranscriptPanel from '../Common/TranscriptPanel';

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
    posterUrl?: string;
    isPreview?: boolean;
    onLoadOriginal?: () => void;
    deferOriginalLoad?: boolean;
    seekRequest?: {
        requestId: number;
        seconds: number;
    } | null;
}

type FullscreenTarget = HTMLDivElement & {
    webkitRequestFullscreen?: () => Promise<void> | void;
    mozRequestFullScreen?: () => Promise<void> | void;
    msRequestFullscreen?: () => Promise<void> | void;
};

type FullscreenDocument = Document & {
    webkitFullscreenElement?: Element | null;
    mozFullScreenElement?: Element | null;
    msFullscreenElement?: Element | null;
    webkitExitFullscreen?: () => Promise<void> | void;
    mozCancelFullScreen?: () => Promise<void> | void;
    msExitFullscreen?: () => Promise<void> | void;
};

const VideoPlayer: React.FC<VideoPlayerProps> = ({
    fileUuid,
    filename,
    shareToken,
    onPlayStateChange,
    onVolumeChange,
    initialVolume = 1.0,
    storageMode,
    sourceUrl,
    posterUrl,
    isPreview = false,
    onLoadOriginal,
    deferOriginalLoad = false,
    seekRequest,
}) => {
    const { t } = useTranslation();
    const videoRef = useRef<HTMLVideoElement>(null);
    const wrapperRef = useRef<HTMLDivElement>(null);
    const [playing, setPlaying] = useState(false);
    const [volume, setVolume] = useState(initialVolume);
    const [controlsVisible, setControlsVisible] = useState(true);
    const [showTranscript, setShowTranscript] = useState(false);
    const [currentTime, setCurrentTime] = useState(0);
    const [duration, setDuration] = useState(0);
    const [isFullscreen, setIsFullscreen] = useState(false);
    const [isNarrowLayout, setIsNarrowLayout] = useState(false);
    const controlsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const onPlayStateChangeRef = useRef(onPlayStateChange);

    const isPhysicalStorage = storageMode === 'FileSystem' || (!storageMode && fileUuid && /^\d+$/.test(fileUuid));

    const getFullscreenElement = () => {
        const fullscreenDocument = document as FullscreenDocument;
        return (
            document.fullscreenElement ||
            fullscreenDocument.webkitFullscreenElement ||
            fullscreenDocument.mozFullScreenElement ||
            fullscreenDocument.msFullscreenElement ||
            null
        );
    };

    const isSlimTransport = isNarrowLayout;

    const enterFullscreen = async () => {
        const wrapper = wrapperRef.current as FullscreenTarget | null;
        if (!wrapper) return;

        if (wrapper.requestFullscreen) {
            await wrapper.requestFullscreen();
        } else if (wrapper.webkitRequestFullscreen) {
            wrapper.webkitRequestFullscreen();
        } else if (wrapper.mozRequestFullScreen) {
            wrapper.mozRequestFullScreen();
        } else if (wrapper.msRequestFullscreen) {
            wrapper.msRequestFullscreen();
        }
    };

    const exitFullscreen = async () => {
        const fullscreenDocument = document as FullscreenDocument;

        if (document.exitFullscreen) {
            await document.exitFullscreen();
        } else if (fullscreenDocument.webkitExitFullscreen) {
            fullscreenDocument.webkitExitFullscreen();
        } else if (fullscreenDocument.mozCancelFullScreen) {
            fullscreenDocument.mozCancelFullScreen();
        } else if (fullscreenDocument.msExitFullscreen) {
            fullscreenDocument.msExitFullscreen();
        }
    };

    const toggleFullscreen = () => {
        if (getFullscreenElement() === wrapperRef.current) {
            void exitFullscreen();
            return;
        }

        void enterFullscreen();
    };

    const resolveUrl = (type: 'content' | 'thumbnail') => {
        if (type === 'content') {
            if (sourceUrl) return sourceUrl;
            if (deferOriginalLoad) return '';
        }
        if (type === 'thumbnail' && posterUrl) return posterUrl;
        if (type === 'thumbnail' && isPhysicalStorage) return '';
        if (shareToken) {
            let url = `/api/v1/public/shares/${shareToken}/${type}`;
            const uuid = fileUuid?.trim();
            if (uuid) url += `?uuid=${encodeURIComponent(uuid)}`;
            return url;
        }
        return `/api/fs/files/${fileUuid}${type === 'thumbnail' ? '/thumbnail' : ''}`;
    };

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

    const contentUrl = resolveUrl('content');
    const handleVideoError = () => {
        if (isPreview) {
            onLoadOriginal?.();
        }
    };

    useEffect(() => {
        onPlayStateChangeRef.current = onPlayStateChange;
    }, [onPlayStateChange]);

    useEffect(() => {
        clearControlsTimer();
    }, [fileUuid, shareToken, sourceUrl]);

    useEffect(() => () => {
        clearControlsTimer();
    }, []);

    useEffect(() => {
        const video = videoRef.current;
        if (!video) return;

        const onPlay = () => {
            setPlaying(true);
            onPlayStateChangeRef.current?.(true);
        };
        const onPause = () => {
            setPlaying(false);
            onPlayStateChangeRef.current?.(false);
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
    }, []);

    useEffect(() => {
        const video = videoRef.current;
        if (!video || !seekRequest) return undefined;

        const seek = () => {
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
    }, [seekRequest]);

    useEffect(() => {
        const updateFullscreenState = () => {
            setIsFullscreen(getFullscreenElement() === wrapperRef.current);
        };

        updateFullscreenState();
        document.addEventListener('fullscreenchange', updateFullscreenState);
        document.addEventListener('webkitfullscreenchange', updateFullscreenState);
        document.addEventListener('mozfullscreenchange', updateFullscreenState);
        document.addEventListener('MSFullscreenChange', updateFullscreenState);

        return () => {
            document.removeEventListener('fullscreenchange', updateFullscreenState);
            document.removeEventListener('webkitfullscreenchange', updateFullscreenState);
            document.removeEventListener('mozfullscreenchange', updateFullscreenState);
            document.removeEventListener('MSFullscreenChange', updateFullscreenState);
        };
    }, []);

    useLayoutEffect(() => {
        const element = wrapperRef.current;
        if (!element) return;

        const BREAKPOINT = 720;
        const updateLayout = (width: number) => {
            setIsNarrowLayout(width < BREAKPOINT);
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

    return (
        <div
            ref={wrapperRef}
            onMouseMove={showControls}
            onTouchStart={showControls}
            style={{ width: '100%', height: '100%', position: 'relative', background: '#000', overflow: 'hidden' }}
        >
            <PreviewSourceMenu visible={isPreview && Boolean(onLoadOriginal)} onLoadOriginal={onLoadOriginal || (() => {})} />

            <video
                ref={videoRef}
                src={contentUrl || undefined}
                poster={resolveUrl('thumbnail')}
                playsInline
                preload="metadata"
                onClick={togglePlay}
                onError={handleVideoError}
                title={filename}
                style={{ width: '100%', height: '100%', objectFit: 'contain' }}
            />

            {/* Controls Overlay */}
            <div style={{
                position: 'absolute', bottom: 0, left: 0, right: 0,
                padding: '20px',
                background: 'linear-gradient(transparent, rgba(0,0,0,0.8))',
                opacity: (controlsVisible || showTranscript) ? 1 : 0,
                transition: 'opacity 0.3s ease',
                pointerEvents: (controlsVisible || showTranscript) ? 'auto' : 'none',
                display: 'flex', flexDirection: 'column', gap: '8px'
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
                    style={{ width: '100%', accentColor: 'var(--accent-primary)', height: '4px', cursor: 'pointer' }}
                />

                <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
                    <button onClick={togglePlay} style={{ background: 'none', border: 'none', color: '#fff', cursor: 'pointer' }}>
                        {playing ? <Pause size={24} /> : <Play size={24} fill="#fff" />}
                    </button>

                    <div style={{ fontSize: '13px', color: '#fff', fontFamily: 'monospace', minWidth: '100px' }}>
                        {formatTime(currentTime)} / {formatTime(duration)}
                    </div>

                    <div style={{ flex: 1 }} />

                    <button
                        onClick={toggleTranscript}
                        aria-label={showTranscript ? t('preview.transcriptHide', 'Hide transcript') : t('preview.transcriptShow', 'Show transcript')}
                        title={showTranscript ? t('preview.transcriptHide', 'Hide transcript') : t('preview.transcriptShow', 'Show transcript')}
                        style={{
                            background: showTranscript ? 'rgba(255,255,255,0.1)' : 'transparent',
                            border: '1px solid rgba(255,255,255,0.12)',
                            color: showTranscript ? 'var(--accent-primary)' : '#fff',
                            cursor: 'pointer',
                            borderRadius: '8px',
                            padding: isSlimTransport ? 8 : '8px 10px',
                            display: 'flex',
                            alignItems: 'center',
                            gap: isSlimTransport ? 0 : '6px',
                        }}
                    >
                        <FileText size={18} />
                        {!isSlimTransport && (
                            <span style={{ fontSize: '12px', fontWeight: 600 }}>
                                {t('preview.transcript', 'Transcript')}
                            </span>
                        )}
                    </button>

                    {/* Volume */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <button onClick={() => {
                            if (videoRef.current) {
                                videoRef.current.muted = !videoRef.current.muted;
                                setVolume(videoRef.current.muted ? 0 : videoRef.current.volume);
                            }
                        }} style={{ background: 'none', border: 'none', color: '#fff', cursor: 'pointer' }}>
                            {volume === 0 ? <VolumeX size={20} /> : <Volume2 size={20} />}
                        </button>
                        <input
                            type="range"
                            min="0"
                            max="1"
                            step="0.01"
                            value={volume}
                            onChange={(e) => {
                                const v = parseFloat(e.target.value);
                                setVolume(v);
                                if (videoRef.current) {
                                    videoRef.current.volume = v;
                                    videoRef.current.muted = v === 0;
                                }
                                onVolumeChange?.(v);
                            }}
                            style={{ width: '80px', accentColor: '#fff', height: '4px', cursor: 'pointer' }}
                        />
                    </div>

                    <button
                        onClick={toggleFullscreen}
                        aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
                        title={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
                        style={{ background: 'none', border: 'none', color: '#fff', cursor: 'pointer' }}
                    >
                        {isFullscreen ? <Minimize2 size={20} /> : <Maximize size={20} />}
                    </button>
                </div>
            </div>

            <TranscriptPanel
                open={showTranscript}
                fileUuid={fileUuid}
                filename={filename}
                currentTime={currentTime}
                onSeek={handleTranscriptSeek}
                onClose={handleTranscriptClose}
                shareToken={shareToken}
                variant="video"
                placement="right"
                style={{
                    position: 'absolute',
                    top: 16,
                    right: 16,
                    bottom: 108,
                    width: 'min(380px, calc(100% - 32px))',
                    zIndex: 20,
                }}
            />
        </div>
    );
};

export default VideoPlayer;
