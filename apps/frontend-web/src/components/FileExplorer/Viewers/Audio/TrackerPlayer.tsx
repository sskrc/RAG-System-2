import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2, Music2, Pause, Play, Square, Volume2, VolumeX } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';
import { formatMediaTime } from '../../../../utils/fileUtils';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';
import styles from './TrackerPlayer.module.css';

// Tracker/module playback (MOD, XM, S3M, IT, …) via libopenmpt compiled to
// WebAssembly (chiptune3). The runtime is vendored under /libs/chiptune3/
// because its AudioWorklet modules must be served as plain module URLs.

interface TrackerPlayerProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
    compact?: boolean;
}

interface TrackerMeta {
    dur?: number;
    title?: string;
    artist?: string;
    type?: string;
    type_long?: string;
    tracker?: string;
    message?: string;
    songs?: number;
}

interface ChiptunePlayer {
    play(buffer: ArrayBuffer): void;
    stop(): void;
    pause(): void;
    unpause(): void;
    togglePause(): void;
    setPos(seconds: number): void;
    setVol(value: number): void;
    onInitialized(handler: () => void): void;
    onMetadata(handler: (meta: TrackerMeta) => void): void;
    onProgress(handler: (data: { pos: number; order: number; pattern: number; row: number }) => void): void;
    onEnded(handler: () => void): void;
    onError(handler: (error: { type: string }) => void): void;
    context: AudioContext;
    duration?: number;
}

const TrackerPlayer: React.FC<TrackerPlayerProps> = ({ fileUuid, filename, shareToken, compact = false }) => {
    const { t } = useTranslation();
    const playerRef = useRef<ChiptunePlayer | null>(null);
    const seekingRef = useRef(false);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [playing, setPlaying] = useState(false);
    const [started, setStarted] = useState(false);
    const [meta, setMeta] = useState<TrackerMeta | null>(null);
    const [position, setPosition] = useState(0);
    const [patternPos, setPatternPos] = useState<{ order: number; pattern: number; row: number } | null>(null);
    const [volume, setVolume] = useState(0.8);
    const [muted, setMuted] = useState(false);
    const bufferRef = useRef<ArrayBuffer | null>(null);

    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setError(null);
        setMeta(null);
        setPosition(0);
        setPatternPos(null);
        setPlaying(false);
        setStarted(false);

        // libopenmpt runs in an AudioWorklet, which the browser offers only in
        // a secure context (HTTPS or localhost). Over plain HTTP there is
        // nothing to play it with, so say so instead of failing on
        // `audioWorklet` being undefined.
        if (!window.isSecureContext || typeof AudioWorkletNode === 'undefined') {
            setError(t('preview.tracker.needsSecureContext'));
            setLoading(false);
            return undefined;
        }

        (async () => {
            try {
                // Vendored runtime (public/libs/chiptune3); resolved at runtime, not bundled.
                // With the origin on it: Vite's dev server appends `?import` to
                // a dynamic import of a URL that starts with `/` and then
                // refuses a file in public/ (dev-live-check-findings-2026-10-14.md).
                const chiptuneModuleUrl = new URL('/libs/chiptune3/chiptune3.js', window.location.origin).href;
                const [module, response] = await Promise.all([
                    import(/* @vite-ignore */ chiptuneModuleUrl),
                    apiFetch(buildContentUrl(fileUuid, shareToken)),
                ]);
                const buffer = await response.arrayBuffer();
                if (cancelled) return;
                bufferRef.current = buffer;

                const ChiptuneJsPlayer = (module as { ChiptuneJsPlayer: new (cfg: Record<string, unknown>) => ChiptunePlayer }).ChiptuneJsPlayer;
                const player = new ChiptuneJsPlayer({ repeatCount: 0 });
                playerRef.current = player;

                player.onInitialized(() => {
                    if (!cancelled) setLoading(false);
                });
                player.onMetadata(m => {
                    if (!cancelled) setMeta(m);
                });
                player.onProgress(data => {
                    if (cancelled || seekingRef.current) return;
                    setPosition(data.pos);
                    setPatternPos({ order: data.order, pattern: data.pattern, row: data.row });
                });
                player.onEnded(() => {
                    if (!cancelled) {
                        setPlaying(false);
                        setStarted(false);
                        setPosition(0);
                    }
                });
                player.onError(err => {
                    if (!cancelled) setError(t('preview.tracker.decodeError', { type: err.type }));
                });
                player.setVol(volume);
            } catch (e) {
                if (!cancelled) {
                    setError(e instanceof Error ? e.message : String(e));
                    setLoading(false);
                }
            }
        })();

        return () => {
            cancelled = true;
            try {
                playerRef.current?.stop();
                void playerRef.current?.context?.close();
            } catch { /* already closed */ }
            playerRef.current = null;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [fileUuid, shareToken]);

    const handlePlayPause = useCallback(() => {
        const player = playerRef.current;
        if (!player || !bufferRef.current) return;
        void player.context.resume();
        if (!started) {
            // libopenmpt consumes the buffer; hand over a copy so replay works
            player.play(bufferRef.current.slice(0));
            setStarted(true);
            setPlaying(true);
        } else {
            player.togglePause();
            setPlaying(p => !p);
        }
    }, [started]);

    const handleStop = useCallback(() => {
        playerRef.current?.stop();
        setPlaying(false);
        setStarted(false);
        setPosition(0);
        setPatternPos(null);
    }, []);

    const handleSeek = useCallback((value: number) => {
        setPosition(value);
        playerRef.current?.setPos(value);
    }, []);

    const applyVolume = useCallback((value: number, nextMuted: boolean) => {
        setVolume(value);
        setMuted(nextMuted);
        playerRef.current?.setVol(nextMuted ? 0 : value);
    }, []);

    const duration = meta?.dur || 0;
    const title = meta?.title?.trim() || filename;

    if (error) {
        return (
            <StatusPane tone="error">{error}</StatusPane>
        );
    }

    return (
        <div className={styles.playerStage}>
            <div className={`${styles.playerColumn} ${compact ? styles.playerColumnCompact : styles.playerColumnRegular}`}>
                <div className={styles.trackHeader}>
                    {/* A stand-in cover: the module carries no artwork, so this is
                        decoration rather than anything the file said. The gradient
                        stays a literal in both themes because it is a picture, and
                        the glyph on it takes the label colour of a solid fill. */}
                    <div className={styles.coverArt}>
                        <Music2 size={28} />
                    </div>
                    <div className={styles.trackInfo}>
                        <div className={`ui-text-ellipsis ${styles.trackTitle}`}>{title}</div>
                        <div className={styles.trackMeta}>
                            {[meta?.type_long || meta?.type, meta?.tracker, meta?.artist].filter(Boolean).join(' · ') || t('preview.tracker.moduleFile')}
                        </div>
                    </div>
                </div>

                {loading ? (
                    <div className={styles.loadingState}>
                        <Loader2 size={20} className="animate-spin" />
                        <span>{t('preview.loadingPreview')}</span>
                    </div>
                ) : (
                    <>
                        <div className={styles.progress}>
                            <input
                                type="range"
                                min={0}
                                max={Math.max(duration, 0.01)}
                                step={0.1}
                                value={Math.min(position, duration || position)}
                                onPointerDown={() => { seekingRef.current = true; }}
                                onPointerUp={() => { seekingRef.current = false; }}
                                onChange={e => handleSeek(Number(e.target.value))}
                                className={styles.seekSlider}
                                disabled={!started}
                            />
                            <div className={styles.timeReadout}>
                                <span>{formatMediaTime(position)}</span>
                                {patternPos && (
                                    <span>
                                        {t('preview.tracker.position', patternPos)}
                                    </span>
                                )}
                                <span>{duration ? formatMediaTime(duration) : '--:--'}</span>
                            </div>
                        </div>

                        <div className={styles.transport}>
                            <button
                                type="button"
                                onClick={handleStop}
                                disabled={!started}
                                aria-label={t('preview.stop')}
                                title={t('preview.stop')}
                                className={`ui-icon-button ui-icon-button--round ${styles.stopButton} ${started ? styles.stopButtonStarted : styles.stopButtonIdle}`}
                            >
                                <Square size={16} />
                            </button>
                            <button
                                type="button"
                                onClick={handlePlayPause}
                                aria-label={playing ? t('preview.pause') : t('preview.play')}
                                title={playing ? t('preview.pause') : t('preview.play')}
                                className={`ui-playback-toggle ${styles.playPauseButton}`}
                            >
                                {playing ? <Pause size={24} /> : <Play size={24} className={styles.playIcon} />}
                            </button>
                            <div className={styles.volumeControl}>
                                <button
                                    type="button"
                                    onClick={() => applyVolume(volume, !muted)}
                                    aria-label={muted || volume === 0 ? t('preview.unmute') : t('preview.mute')}
                                    title={muted || volume === 0 ? t('preview.unmute') : t('preview.mute')}
                                    className="ui-icon-button"
                                >
                                    {muted || volume === 0 ? <VolumeX size={18} /> : <Volume2 size={18} />}
                                </button>
                                <input
                                    type="range"
                                    min={0}
                                    max={1}
                                    step={0.01}
                                    value={muted ? 0 : volume}
                                    onChange={e => applyVolume(Number(e.target.value), false)}
                                    className={styles.volumeSlider}
                                />
                            </div>
                        </div>

                        {!compact && meta?.message?.trim() && (
                            <div className={`vw-card vw-scroll ${styles.songMessage}`}>
                                <div className="vw-card-label">
                                    {t('preview.tracker.songMessage')}
                                </div>
                                {/* `.vw-code`: the song message is the module author
                                    talking, often as ASCII art, so it wants the
                                    monospaced plain ink a listing gets rather than
                                    the app's body colour. */}
                                <pre className={`vw-code ${styles.songMessageText}`}>{meta.message}</pre>
                            </div>
                        )}
                    </>
                )}
            </div>
        </div>
    );
};

export default TrackerPlayer;
