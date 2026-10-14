import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';
import styles from './MpegtsPlayer.module.css';

// MPEG-TS (.m2ts/.mts, AVCHD camcorder clips) and FLV playback via
// mpegts.js, which remuxes the stream into MSE-friendly fMP4.

interface MpegtsPlayerProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
}

const MpegtsPlayer: React.FC<MpegtsPlayerProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const videoRef = useRef<HTMLVideoElement>(null);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        const video = videoRef.current;
        if (!video) return;

        let player: { destroy: () => void } | null = null;
        let cancelled = false;

        (async () => {
            try {
                const { default: mpegts } = await import('mpegts.js');
                if (cancelled) return;
                if (!mpegts.isSupported()) {
                    setError(t('preview.mpegts.unsupported'));
                    return;
                }

                const ext = filename.split('.').pop()?.toLowerCase() || '';
                const type = ext === 'flv' ? 'flv' : (ext === 'm2ts' || ext === 'mts' ? 'm2ts' : 'mpegts');
                const instance = mpegts.createPlayer({
                    type,
                    isLive: false,
                    // Absolute on purpose: with enableWorker the loader runs in a blob:
                    // worker, where a root-relative `/api/fs/files/…` has no base and
                    // every load failed with "Failed to parse URL".
                    url: new URL(buildContentUrl(fileUuid, shareToken), window.location.href).href,
                }, {
                    lazyLoad: true,
                    enableWorker: true,
                });
                player = instance;
                instance.on(mpegts.Events.ERROR, (errorType: string, errorDetail: string) => {
                    setError(`${errorType}: ${errorDetail}`);
                });
                instance.attachMediaElement(video);
                instance.load();
            } catch (e) {
                if (!cancelled) setError(e instanceof Error ? e.message : String(e));
            }
        })();

        return () => {
            cancelled = true;
            try { player?.destroy(); } catch { /* already destroyed */ }
        };
    }, [fileUuid, shareToken, filename, t]);

    if (error) {
        return (
            <div className="status-pane status-pane--filled status-pane--stacked status-pane--padded">
                <AlertCircle size={32} />
                <span>{error}</span>
                <a href={buildContentUrl(fileUuid, shareToken)} download={filename} className={styles.downloadLink}>
                    {t('preview.downloadFile')}
                </a>
            </div>
        );
    }

    return (
        // `.vw-stage` for the ground and the centring: the native <video> controls
        // are the browser's, so this viewer has nothing of its own on the frame.
        <div className={`vw-stage ${styles.videoStage}`}>
            <video
                ref={videoRef}
                controls
                playsInline
                title={filename}
                className={styles.video}
            />
        </div>
    );
};

export default MpegtsPlayer;
