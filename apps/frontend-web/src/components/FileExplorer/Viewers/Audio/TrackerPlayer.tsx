import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2, Music2, Pause, Play, Square, Volume2, VolumeX } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';
import { formatMediaTime } from '../../../../utils/fileUtils';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';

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

        (async () => {
            try {
                // Vendored runtime (public/libs/chiptune3); resolved at runtime, not bundled
                const chiptuneModuleUrl = '/libs/chiptune3/chiptune3.js';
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
                    if (!cancelled) setError(t('preview.tracker.decodeError', 'モジュールのデコードに失敗しました ({{type}})', { type: err.type }));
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
        <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--viewer-canvas)', overflowY: 'auto' }}>
            <div style={{ width: '100%', maxWidth: compact ? '100%' : '520px', padding: compact ? 'var(--space-5)' : 'var(--space-9)', display: 'flex', flexDirection: 'column', gap: 'var(--space-7)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-6)' }}>
                    {/* A stand-in cover: the module carries no artwork, so this is
                        decoration rather than anything the file said. The gradient
                        stays a literal in both themes because it is a picture, and
                        the glyph on it takes the label colour of a solid fill. */}
                    <div style={{ width: '64px', height: '64px', borderRadius: 'var(--radius-3)', background: 'linear-gradient(135deg, #7c3aed, #db2777)', color: 'var(--on-solid)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                        <Music2 size={28} />
                    </div>
                    <div style={{ minWidth: 0 }}>
                        <div className="ui-text-ellipsis" style={{ color: 'var(--text-primary)', fontWeight: 'var(--weight-semibold)', fontSize: 'var(--text-4)' }}>{title}</div>
                        <div style={{ color: 'var(--text-muted)', fontSize: 'var(--text-2)', marginTop: 'var(--space-2)' }}>
                            {[meta?.type_long || meta?.type, meta?.tracker, meta?.artist].filter(Boolean).join(' · ') || t('preview.tracker.moduleFile', 'トラッカーモジュール')}
                        </div>
                    </div>
                </div>

                {loading ? (
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 'var(--space-4)', color: 'var(--text-muted)', padding: 'var(--space-7)' }}>
                        <Loader2 size={20} className="animate-spin" />
                        <span>{t('preview.loadingPreview')}</span>
                    </div>
                ) : (
                    <>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
                            <input
                                type="range"
                                min={0}
                                max={Math.max(duration, 0.01)}
                                step={0.1}
                                value={Math.min(position, duration || position)}
                                onPointerDown={() => { seekingRef.current = true; }}
                                onPointerUp={() => { seekingRef.current = false; }}
                                onChange={e => handleSeek(Number(e.target.value))}
                                style={{ width: '100%' }}
                                disabled={!started}
                            />
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 'var(--text-2)', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                                <span>{formatMediaTime(position)}</span>
                                {patternPos && (
                                    <span>
                                        {t('preview.tracker.position', 'Order {{order}} / Pattern {{pattern}} / Row {{row}}', patternPos)}
                                    </span>
                                )}
                                <span>{duration ? formatMediaTime(duration) : '--:--'}</span>
                            </div>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-6)', justifyContent: 'center' }}>
                            <button
                                onClick={handleStop}
                                disabled={!started}
                                className="ui-icon-button ui-icon-button--round"
                                style={{ width: '40px', height: '40px', cursor: started ? 'pointer' : 'default', opacity: started ? 1 : 0.4 }}
                            >
                                <Square size={16} />
                            </button>
                            <button
                                onClick={handlePlayPause}
                                className="ui-playback-toggle"
                                style={{ width: '56px', height: '56px' }}
                            >
                                {playing ? <Pause size={24} /> : <Play size={24} style={{ marginLeft: 'var(--space-1)' }} />}
                            </button>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                                <button
                                    onClick={() => applyVolume(volume, !muted)}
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
                                    style={{ width: '80px' }}
                                />
                            </div>
                        </div>

                        {!compact && meta?.message?.trim() && (
                            <div className="vw-card vw-scroll" style={{ maxHeight: '180px', overflowY: 'auto' }}>
                                <div className="vw-card-label">
                                    {t('preview.tracker.songMessage', 'ソングメッセージ')}
                                </div>
                                {/* `.vw-code`: the song message is the module author
                                    talking, often as ASCII art, so it wants the
                                    monospaced plain ink a listing gets rather than
                                    the app's body colour. */}
                                <pre className="vw-code" style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{meta.message}</pre>
                            </div>
                        )}
                    </>
                )}
            </div>
        </div>
    );
};

export default TrackerPlayer;
