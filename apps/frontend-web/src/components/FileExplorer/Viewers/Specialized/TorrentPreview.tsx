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

import { useFileUrls } from '../Common/ShareContext';
import { apiFetch } from '../../../../lib/api';
import { useExternalService } from '../../../../config';
import ExternalServiceUnavailable from '../../../common/ExternalServiceUnavailable';
import { summarizeTorrent, type TorrentSummary } from './torrentSummary';
import styles from './TorrentPreview.module.css';

// What the preview uses of the prebuilt browser bundle, which has no declarations.
interface TorrentHandle {
    progress: number;
    downloadSpeed: number;
    uploadSpeed: number;
    numPeers: number;
    downloaded: number;
    timeRemaining: number;
    files: { name: string; length: number; getBlob: (callback: (error: unknown, blob?: Blob) => void) => void }[];
    on: (event: 'download' | 'upload' | 'done', listener: () => void) => void;
    pause: () => void;
    resume: () => void;
}
interface TorrentClient {
    add: (torrent: Uint8Array, onReady: (torrent: TorrentHandle) => void) => void;
    on: (event: 'error', listener: (error: unknown) => void) => void;
    destroy: () => void;
}

interface TorrentPreviewProps {
    fileUuid: string;
    shareToken?: string;
}

/** The host of a tracker URL, for the list the reader sees before pressing start. */
const trackerHost = (url: string): string => {
    try {
        return new URL(url).host || url;
    } catch {
        return url;
    }
};

const TorrentPreview: React.FC<TorrentPreviewProps> = ({ fileUuid, shareToken }) => {
    const { t } = useTranslation();
    const { contentUrl } = useFileUrls({ shareToken });
    const service = useExternalService('torrent');
    const [torrent, setTorrent] = useState<TorrentHandle | null>(null);
    const [metadata, setMetadata] = useState<TorrentSummary | null>(null);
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
    const clientRef = useRef<TorrentClient | null>(null);
    const bytesRef = useRef<Uint8Array | null>(null);
    const disposedRef = useRef(false);

    // Opening the file only reads it. WebTorrent connects to the trackers the
    // file names and sends them a WebRTC offer the moment it has the metadata,
    // `pause()` or not, so it is not created until the reader presses start
    // (SD-81).
    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        disposedRef.current = false;
        bytesRef.current = null;
        setMetadata(null);
        setTorrent(null);
        setError(null);
        setIsDownloading(false);

        (async () => {
            try {
                const res = await apiFetch(contentUrl(fileUuid), { signal });
                const bytes = new Uint8Array(await res.arrayBuffer());
                const summary = await summarizeTorrent(bytes);
                if (signal.aborted) return;
                bytesRef.current = bytes;
                setMetadata(summary);
            } catch (e) {
                if (!signal.aborted) setError(e instanceof Error ? e.message : String(e));
            }
        })();

        return () => {
            controller.abort();
            disposedRef.current = true;
            clientRef.current?.destroy();
            clientRef.current = null;
        };
    }, [fileUuid, contentUrl]);

    const onTorrentReady = (ready: TorrentHandle) => {
        if (disposedRef.current) return;
        setTorrent(ready);

        ready.on('download', () => {
            if (disposedRef.current) return;
            setStatus({
                progress: ready.progress,
                downloadSpeed: ready.downloadSpeed,
                uploadSpeed: ready.uploadSpeed,
                numPeers: ready.numPeers,
                downloaded: ready.downloaded,
                timeRemaining: ready.timeRemaining,
                paused: false
            });
        });

        ready.on('upload', () => {
            if (disposedRef.current) return;
            setStatus(prev => ({ ...prev, uploadSpeed: ready.uploadSpeed }));
        });

        ready.on('done', () => {
            if (disposedRef.current) return;
            setIsDownloading(false);
            setStatus(prev => ({ ...prev, progress: 1 }));
        });
    };

    const startClient = async () => {
        const bytes = bytesRef.current;
        if (!bytes || clientRef.current || !service.available) return;
        setIsDownloading(true);
        try {
            // @ts-expect-error the prebuilt browser bundle has no declarations
            const { default: WebTorrent } = await import('webtorrent/dist/webtorrent.min.js');
            if (disposedRef.current) return;
            const client: TorrentClient = new WebTorrent();
            clientRef.current = client;
            client.on('error', (err) => {
                console.error('WebTorrent Error:', err);
                if (!disposedRef.current) {
                    setError(err instanceof Error ? err.message : String(err));
                }
            });
            client.add(bytes, onTorrentReady);
        } catch (e) {
            if (!disposedRef.current) setError(e instanceof Error ? e.message : String(e));
        }
    };

    const toggleDownload = () => {
        if (!clientRef.current) {
            void startClient();
            return;
        }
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

    const handleSaveFile = (file: TorrentHandle['files'][number]) => {
        file.getBlob((err, blob) => {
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
        torrent.files.forEach((f) => handleSaveFile(f));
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
        <div className={`vw-ground vw-scroll ${styles.dashboard}`}>
            <div className={styles.cardColumn}>
                {/* Header Card */}
                <div className={`glass ${styles.headerCard}`}>
                    <div className={styles.headerWatermark}>
                        <MagnetIcon size={80} />
                    </div>

                    <h2 className={styles.torrentName}>{metadata.name}</h2>
                    <p className={styles.infoHash}>HASH: {metadata.infoHash}</p>

                    <div className={styles.statsGrid}>
                        <StatItem icon={<Files size={16} />} label={t('torrent.totalSize')} value={formatSize(metadata.length)} />
                        <StatItem icon={<Server size={16} />} label={t('torrent.peers')} value={status.numPeers.toString()} />
                        <StatItem icon={<Activity size={16} />} label={t('torrent.downloaded')} value={formatSize(status.downloaded)} />
                        <StatItem icon={<Globe size={16} />} label={t('torrent.speeds')} value={`${formatSize(status.downloadSpeed)}/s ↓`} />
                    </div>
                </div>

                {/* Progress Card */}
                <div className={`glass ${styles.progressCard}`}>
                    <div className={styles.progressHeader}>
                        <span className={styles.progressStatus}>
                            {status.progress === 1 ? t('torrent.completed') : (isDownloading ? t('torrent.downloading') : t('torrent.ready'))}
                        </span>
                        <span className={styles.progressPercent}>{(status.progress * 100).toFixed(1)}%</span>
                    </div>

                    <div className={styles.progressTrack}>
                        {/* The accent pair, which is what the two indigo /
                            violet literals here were: this bar reports the
                            app's own progress, not anything the file says. */}
                        <motion.div
                            initial={{ width: 0 }}
                            animate={{ width: `${status.progress * 100}%` }}
                            className={styles.progressFill}
                        />
                    </div>

                    {/* Where pressing start connects to: the file names it. Until then
                        nothing has left the page (SD-81). */}
                    {!torrent && (service.available ? (
                        <div className={styles.trackerInfo}>
                            <div className={styles.trackerLabel}>{t('torrent.trackers')}</div>
                            <div className={styles.trackerHosts}>
                                {metadata.announce.length ? metadata.announce.slice(0, 8).map(trackerHost).join(', ') + (metadata.announce.length > 8 ? ` (+${metadata.announce.length - 8})` : '') : t('torrent.noTrackers')}
                            </div>
                            <div>{t('torrent.trackersNote')}</div>
                        </div>
                    ) : (
                        <div className={styles.serviceNotice}>
                            <ExternalServiceUnavailable service="torrent" state={service} compact />
                        </div>
                    ))}

                    <div className={styles.actions}>
                        <button
                            onClick={toggleDownload}
                            disabled={status.progress === 1 || (!service.available && !torrent)}
                            className={`${isDownloading ? "ui-secondary-action" : "ui-primary-action"} ${styles.toggleButton}`}
                        >
                            {status.progress === 1 ? (
                                <span className={styles.buttonLabel}><CheckCircle2 size={20} /> {t('torrent.completed')}</span>
                            ) : (
                                isDownloading ? (
                                    <span className={styles.buttonLabel}><Pause size={20} /> {t('torrent.pause')}</span>
                                ) : (
                                    <span className={styles.buttonLabel}><Play size={20} /> {t('torrent.start')}</span>
                                )
                            )}
                        </button>

                        {status.progress === 1 && (
                            <button
                                onClick={handleSaveAll}
                                className={`ui-primary-action ${styles.saveAllButton}`}
                            >
                                <span className={styles.buttonLabel}><Download size={20} /> {t('torrent.downloadToPC')}</span>
                            </button>
                        )}
                    </div>
                </div>

                {/* File List */}
                <div className={`glass ${styles.fileListCard}`}>
                    <h3 className={styles.fileListTitle}>
                        <Files size={20} /> {t('torrent.files')}
                    </h3>
                    <div className={styles.fileList}>
                        {metadata.files.map((f, i) => (
                            /* `--viewer-bar`, not `--viewer-canvas`: these rows
                               were LIGHTER than the card behind them, and the
                               hairline gaps only read because of it. Once the
                               ground stopped being a fixed near-black, the
                               canvas token would have put them a step DARKER
                               than the card in both themes and turned the list
                               into a well. `--viewer-bar` is the token for one
                               step up off the canvas, which is the relationship
                               this list was drawn with. */
                            <div key={i} className={styles.fileRow}>
                                <div className={styles.fileInfo}>
                                    <Files size={16} className={styles.fileIcon} />
                                    <span className={styles.fileName}>{f.name}</span>
                                </div>
                                <div className={styles.fileActions}>
                                    <span className={styles.fileSize}>{formatSize(f.length)}</span>
                                    {status.progress === 1 && (
                                        <button
                                            onClick={() => { const live = torrent?.files[i]; if (live) handleSaveFile(live); }}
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
    <div className={styles.statItem}>
        <div className={styles.statLabel}>
            {icon} {label}
        </div>
        <div className={styles.statValue}>{value}</div>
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
