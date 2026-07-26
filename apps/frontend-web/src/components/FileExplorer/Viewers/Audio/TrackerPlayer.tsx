import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Loader2, Music2, Pause, Play, Square, Volume2, VolumeX } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';
import { formatMediaTime } from '../../../../utils/fileUtils';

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
                    fetch(buildContentUrl(fileUuid, shareToken)),
                ]);
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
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
            <div style={{ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '12px', color: 'var(--text-muted)', background: '#1e1e2e', padding: '24px', textAlign: 'center' }}>
                <AlertCircle size={32} />
                <span>{error}</span>
            </div>
        );
    }

    return (
        <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#1e1e2e', overflowY: 'auto' }}>
            <div style={{ width: '100%', maxWidth: compact ? '100%' : '520px', padding: compact ? '12px' : '32px', display: 'flex', flexDirection: 'column', gap: '20px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
                    <div style={{ width: '64px', height: '64px', borderRadius: '12px', background: 'linear-gradient(135deg, #7c3aed, #db2777)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                        <Music2 size={28} color="#fff" />
                    </div>
                    <div style={{ minWidth: 0 }}>
                        <div style={{ color: '#fff', fontWeight: 600, fontSize: '16px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{title}</div>
                        <div style={{ color: 'var(--text-muted)', fontSize: '12px', marginTop: '4px' }}>
                            {[meta?.type_long || meta?.type, meta?.tracker, meta?.artist].filter(Boolean).join(' · ') || t('preview.tracker.moduleFile', 'トラッカーモジュール')}
                        </div>
                    </div>
                </div>

                {loading ? (
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', color: 'var(--text-muted)', padding: '20px' }}>
                        <Loader2 size={20} className="animate-spin" />
                        <span>{t('preview.loadingPreview')}</span>
                    </div>
                ) : (
                    <>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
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
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                                <span>{formatMediaTime(position)}</span>
                                {patternPos && (
                                    <span>
                                        {t('preview.tracker.position', 'Order {{order}} / Pattern {{pattern}} / Row {{row}}', patternPos)}
                                    </span>
                                )}
                                <span>{duration ? formatMediaTime(duration) : '--:--'}</span>
                            </div>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: '16px', justifyContent: 'center' }}>
                            <button
                                onClick={handleStop}
                                disabled={!started}
                                style={{ background: 'rgba(255,255,255,0.08)', border: 'none', borderRadius: '50%', width: '40px', height: '40px', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', cursor: started ? 'pointer' : 'default', opacity: started ? 1 : 0.4 }}
                            >
                                <Square size={16} />
                            </button>
                            <button
                                onClick={handlePlayPause}
                                style={{ background: 'var(--accent-primary)', border: 'none', borderRadius: '50%', width: '56px', height: '56px', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', cursor: 'pointer' }}
                            >
                                {playing ? <Pause size={24} /> : <Play size={24} style={{ marginLeft: '3px' }} />}
                            </button>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                <button
                                    onClick={() => applyVolume(volume, !muted)}
                                    style={{ background: 'transparent', border: 'none', color: '#ccc', cursor: 'pointer', display: 'flex' }}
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
                            <div style={{ background: 'rgba(255,255,255,0.04)', borderRadius: '10px', padding: '14px', maxHeight: '180px', overflowY: 'auto' }}>
                                <div style={{ color: 'var(--text-muted)', fontSize: '11px', marginBottom: '8px', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                                    {t('preview.tracker.songMessage', 'ソングメッセージ')}
                                </div>
                                <pre style={{ margin: 0, whiteSpace: 'pre-wrap', color: '#bbb', fontSize: '12px', fontFamily: 'var(--font-mono)' }}>{meta.message}</pre>
                            </div>
                        )}
                    </>
                )}
            </div>
        </div>
    );
};

export default TrackerPlayer;
