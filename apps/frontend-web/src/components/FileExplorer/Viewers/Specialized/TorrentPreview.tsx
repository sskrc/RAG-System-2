import React, { useState, useEffect, useRef } from 'react';
import { Download, Play, Pause, Activity, Files, Server, Globe, CheckCircle2 } from 'lucide-react';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { formatSize } from '../../../../utils/fileUtils';
import { Buffer } from 'buffer';

// Local polyfills for WebTorrent
if (typeof window !== 'undefined') {
    (window as any).global = window;
    (window as any).Buffer = Buffer;
    (window as any).process = {
        env: {},
        browser: true,
        version: '',
        nextTick: (cb: any) => setTimeout(cb, 0)
    };
}

// @ts-expect-error the prebuilt browser bundle has no declarations
import WebTorrent from 'webtorrent/dist/webtorrent.min.js';
import { useFileUrls } from '../Common/ShareContext';
import { apiFetch } from '../../../../lib/api';

interface TorrentPreviewProps {
    fileUuid: string;
    shareToken?: string;
}

const TorrentPreview: React.FC<TorrentPreviewProps> = ({ fileUuid, shareToken }) => {
    const { t } = useTranslation();
    const { contentUrl } = useFileUrls({ shareToken });
    const [torrent, setTorrent] = useState<WebTorrent.Torrent | null>(null);
    const [metadata, setMetadata] = useState<{
        name: string;
        infoHash: string;
        length: number;
        files: { name: string; length: number }[];
    } | null>(null);
    const [status, setStatus] = useState({
        progress: 0,
        downloadSpeed: 0,
        uploadSpeed: 0,
        numPeers: 0,
        downloaded: 0,
        timeRemaining: 0,
        paused: false
    });
    const [isDownloading, setIsDownloading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const clientRef = useRef<WebTorrent.Instance | null>(null);

    useEffect(() => {
        const client = new WebTorrent();
        clientRef.current = client;
        let disposed = false;

        const torrentUrl = contentUrl(fileUuid);
        const onTorrentReady = (t: any) => {
            if (disposed) return;
            setTorrent(t);
            setMetadata({
                name: t.name,
                infoHash: t.infoHash,
                length: t.length,
                files: t.files.map((f: any) => ({ name: f.name, length: f.length }))
            });

            t.on('download', () => {
                if (disposed) return;
                setStatus({
                    progress: t.progress,
                    downloadSpeed: t.downloadSpeed,
                    uploadSpeed: t.uploadSpeed,
                    numPeers: t.numPeers,
                    downloaded: t.downloaded,
                    timeRemaining: t.timeRemaining,
                    paused: false
                });
            });

            t.on('upload', () => {
                if (disposed) return;
                setStatus(prev => ({ ...prev, uploadSpeed: t.uploadSpeed }));
            });

            t.on('done', () => {
                if (disposed) return;
                setIsDownloading(false);
                setStatus(prev => ({ ...prev, progress: 1 }));
            });

            // Auto-pause immediately to wait for user interaction
            t.pause();
        };

        const loadTorrent = async () => {
            try {
                const res = await apiFetch(torrentUrl);
                const arr = new Uint8Array(await res.arrayBuffer());
                if (disposed) return;
                client.add(arr as any, onTorrentReady);
            } catch {
                // Fallback: let WebTorrent fetch URL directly
                if (disposed) return;
                client.add(torrentUrl, onTorrentReady);
            }
        };
        loadTorrent();

        client.on('error', (err: any) => {
            console.error('WebTorrent Error:', err);
            if (!disposed) {
                setError(err instanceof Error ? err.message : String(err));
            }
        });

        return () => {
            disposed = true;
            client.destroy();
        };
    }, [fileUuid, contentUrl]);

    const toggleDownload = () => {
        if (!torrent) return;
        if (isDownloading) {
            torrent.pause();
            setIsDownloading(false);
            setStatus(prev => ({ ...prev, paused: true }));
        } else {
            torrent.resume();
            setIsDownloading(true);
            setStatus(prev => ({ ...prev, paused: false }));
        }
    };

    const handleSaveFile = (file: any) => {
        file.getBlob((err: any, blob: any) => {
            if (err || !blob) return;
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = file.name;
            a.click();
            URL.revokeObjectURL(url);
        });
    };

    const handleSaveAll = () => {
        if (!torrent) return;
        torrent.files.forEach((f: any) => handleSaveFile(f));
    };

    if (error) {
        return (
            <div className="status-pane status-pane--filled status-pane--stacked status-pane--padded status-pane--error">
                <Activity size={48} />
                <p>{t('torrent.error')}: {error}</p>
            </div>
        );
    }

    if (!metadata) {
        return (
            <div className="status-pane status-pane--filled status-pane--stacked">
                <motion.div
                    animate={{ rotate: 360 }}
                    transition={{ repeat: Infinity, duration: 2, ease: "linear" }}
                >
                    <Globe size={48} />
                </motion.div>
                <p>{t('torrent.loadingMetadata')}</p>
            </div>
        );
    }

    return (
        // Nothing here is the torrent file's own pixels - it is a dashboard the
        // app draws ABOUT the file - so the near-black `#0b0b10` it used to
        // paint (the media ground, borrowed) becomes the ordinary viewer
        // canvas and follows the theme. `.vw-ground` rather than `.vw-shell`:
        // this element is both the ground and its own scroll container, which
        // the shell's `overflow: hidden` would break.
        <div className="vw-ground vw-scroll" style={{ width: '100%', height: '100%', overflowY: 'auto', padding: 'var(--space-10)' }}>
            <div style={{ maxWidth: '900px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 'var(--space-9)' }}>
                {/* Header Card */}
                <div className="glass" style={{ padding: 'var(--space-9)', borderRadius: 'var(--radius-5)', position: 'relative', overflow: 'hidden' }}>
                    <div style={{ position: 'absolute', top: 0, right: 0, padding: 'var(--space-8)', opacity: 0.1 }}>
                        <MagnetIcon size={80} />
                    </div>

                    <h2 style={{ fontSize: 'var(--text-7)', fontWeight: 'var(--weight-bold)', marginBottom: 'var(--space-4)' }}>{metadata.name}</h2>
                    <p style={{ color: 'var(--text-muted)', fontSize: 'var(--text-3)', marginBottom: 'var(--space-8)', fontFamily: 'monospace' }}>HASH: {metadata.infoHash}</p>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 'var(--space-6)' }}>
                        <StatItem icon={<Files size={16} />} label={t('torrent.totalSize')} value={formatSize(metadata.length)} />
                        <StatItem icon={<Server size={16} />} label={t('torrent.peers')} value={status.numPeers.toString()} />
                        <StatItem icon={<Activity size={16} />} label={t('torrent.downloaded')} value={formatSize(status.downloaded)} />
                        <StatItem icon={<Globe size={16} />} label={t('torrent.speeds')} value={`${formatSize(status.downloadSpeed)}/s ↓`} />
                    </div>
                </div>

                {/* Progress Card */}
                <div className="glass" style={{ padding: 'var(--space-9)', borderRadius: 'var(--radius-5)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-6)' }}>
                        <span style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-semibold)' }}>
                            {status.progress === 1 ? t('torrent.completed') : (isDownloading ? t('torrent.downloading') : t('torrent.ready'))}
                        </span>
                        <span style={{ fontSize: 'var(--text-6)', fontWeight: 'var(--weight-bold)', color: 'var(--accent-primary)' }}>{(status.progress * 100).toFixed(1)}%</span>
                    </div>

                    <div style={{ height: '12px', background: 'var(--border-hairline)', borderRadius: 'var(--radius-1)', overflow: 'hidden', marginBottom: 'var(--space-9)' }}>
                        {/* The accent pair, which is what the two indigo /
                            violet literals here were: this bar reports the
                            app's own progress, not anything the file says. */}
                        <motion.div
                            initial={{ width: 0 }}
                            animate={{ width: `${status.progress * 100}%` }}
                            style={{ height: '100%', background: 'linear-gradient(90deg, var(--accent-primary), var(--accent-secondary))', borderRadius: 'var(--radius-1)' }}
                        />
                    </div>

                    <div style={{ display: 'flex', gap: 'var(--space-6)' }}>
                        <button
                            onClick={toggleDownload}
                            disabled={status.progress === 1}
                            className={isDownloading ? "ui-secondary-action" : "ui-primary-action"}
                            style={{ flex: 1, padding: 'var(--space-6)', borderRadius: 'var(--radius-3)', fontSize: 'var(--text-4)', fontWeight: 'var(--weight-semibold)' }}
                        >
                            {status.progress === 1 ? (
                                <span style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 'var(--space-4)' }}><CheckCircle2 size={20} /> {t('torrent.completed')}</span>
                            ) : (
                                isDownloading ? (
                                    <span style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 'var(--space-4)' }}><Pause size={20} /> {t('torrent.pause')}</span>
                                ) : (
                                    <span style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 'var(--space-4)' }}><Play size={20} /> {t('torrent.start')}</span>
                                )
                            )}
                        </button>

                        {status.progress === 1 && (
                            <button
                                onClick={handleSaveAll}
                                className="ui-primary-action"
                                style={{ flex: 1, padding: 'var(--space-6)', borderRadius: 'var(--radius-3)', fontSize: 'var(--text-4)', fontWeight: 'var(--weight-semibold)' }}
                            >
                                <span style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 'var(--space-4)' }}><Download size={20} /> {t('torrent.downloadToPC')}</span>
                            </button>
                        )}
                    </div>
                </div>

                {/* File List */}
                <div className="glass" style={{ padding: 'var(--space-9)', borderRadius: 'var(--radius-5)' }}>
                    <h3 style={{ fontSize: 'var(--text-5)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-7)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                        <Files size={20} /> {t('torrent.files')}
                    </h3>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)', background: 'var(--border-hairline)', borderRadius: 'var(--radius-3)', overflow: 'hidden' }}>
                        {torrent?.files.map((f: any, i: number) => (
                            /* `--viewer-bar`, not `--viewer-canvas`: these rows
                               were LIGHTER than the card behind them, and the
                               hairline gaps only read because of it. Once the
                               ground stopped being a fixed near-black, the
                               canvas token would have put them a step DARKER
                               than the card in both themes and turned the list
                               into a well. `--viewer-bar` is the token for one
                               step up off the canvas, which is the relationship
                               this list was drawn with. */
                            <div key={i} style={{ padding: 'var(--space-6) var(--space-7)', background: 'var(--viewer-bar)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-5)' }}>
                                    <Files size={16} style={{ color: 'var(--text-muted)' }} />
                                    <span style={{ fontSize: 'var(--text-3)' }}>{f.name}</span>
                                </div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-7)' }}>
                                    <span style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)' }}>{formatSize(f.length)}</span>
                                    {status.progress === 1 && (
                                        <button
                                            onClick={() => handleSaveFile(f)}
                                            className="ui-icon-button"
                                            title={t('common.download')}
                                        >
                                            <Download size={18} />
                                        </button>
                                    )}
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            </div>
        </div>
    );
};

const StatItem: React.FC<{ icon: React.ReactNode, label: string, value: string }> = ({ icon, label, value }) => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', color: 'var(--text-muted)', fontSize: 'var(--text-2)' }}>
            {icon} {label}
        </div>
        <div style={{ fontSize: 'var(--text-4)', fontWeight: 'var(--weight-semibold)' }}>{value}</div>
    </div>
);

const MagnetIcon: React.FC<{ size?: number }> = ({ size = 24 }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="m6 15-4-4 6.75-6.77a5.41 5.41 0 0 1 7.65 0l3.41 3.41a5.41 5.41 0 0 1 0 7.65L13 22l-4-4 6.75-6.77a2 2 0 1 0-2.83-2.83L6 15Z" />
        <path d="m13 6 5 5" />
        <path d="m9 10 5 5" />
    </svg>
);

export default TorrentPreview;
