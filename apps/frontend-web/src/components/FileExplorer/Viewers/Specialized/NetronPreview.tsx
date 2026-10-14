import React, { useRef, useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { buildContentUrl } from '../Common/fileUrls';
import styles from './NetronPreview.module.css';

interface NetronPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
    fileSizeBytes?: number;
}

const MAX_BROWSER_NETRON_BYTES = 256 * 1024 * 1024; // 256 MiB

const formatBytes = (bytes: number) => {
    if (!Number.isFinite(bytes) || bytes < 0) return 'Unknown';
    if (bytes === 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
    const value = bytes / (1024 ** exp);
    return `${value >= 10 || exp === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[exp]}`;
};

const NetronPreview: React.FC<NetronPreviewProps> = ({ fileUuid, filename, shareToken, fileSizeBytes }) => {
    const { t } = useTranslation();
    const iframeRef = useRef<HTMLIFrameElement>(null);
    const [loading, setLoading] = useState(true);

    // and the model URL we want it to load via the ?url= parameter
    const netronBaseUrl = '/netron/index.html';

    const resolveModelUrl = () => window.location.origin + buildContentUrl(fileUuid, shareToken);

    const modelUrl = resolveModelUrl();
    const resolvedIdentifier = filename || `${fileUuid}`;
    const tooLargeForInlinePreview = typeof fileSizeBytes === 'number' && fileSizeBytes > MAX_BROWSER_NETRON_BYTES;

    // Netron requires absolute URLs or well-formed relative ones to bypass 
    // some internal pathing checks when loading via query parameters. 
    // In our case, passing the absolute path for our API works well.
    const iframeSrc = `${netronBaseUrl}?url=${encodeURIComponent(modelUrl)}&identifier=${encodeURIComponent(resolvedIdentifier)}`;

    // Reset the loading overlay whenever the iframe target changes. Done during render
    // (previous-value pattern) so the new src is committed already hidden behind the spinner.
    const [prevIframeSrc, setPrevIframeSrc] = useState(iframeSrc);
    if (iframeSrc !== prevIframeSrc) {
        setPrevIframeSrc(iframeSrc);
        setLoading(true);
    }

    useEffect(() => {
        const handleIframeLoad = () => {
            setLoading(false);
        };

        const iframe = iframeRef.current;
        if (iframe) {
            iframe.addEventListener('load', handleIframeLoad);
        }

        return () => {
            if (iframe) {
                iframe.removeEventListener('load', handleIframeLoad);
            }
        };
    }, [iframeSrc]);

    return (
        /* Netron is a whole application in an iframe and paints its own
           surface, so the only thing this file owns is the frame around it and
           the panes that stand in for it. `.vw-shell` is that frame: its ground
           shows only while the iframe is still faded out, which is exactly what
           the overlay below covers. */
        <div className="vw-shell">
            {loading && !tooLargeForInlinePreview && (
                /* Opaque rather than the translucent wash this replaces: the
                   iframe under it is held at `opacity: 0` until it loads, so
                   there is nothing to see through, and the blur was doing no
                   work over a flat ground. */
                <div className={`status-pane status-pane--filled status-pane--overlay status-pane--stacked ${styles.loadingOverlay}`}>
                    <div className={`animate-spin ${styles.spinner}`} />
                    <div className={styles.loadingText}>{t('preview.specialized.netronLoading')}</div>
                </div>
            )}

            {!tooLargeForInlinePreview ? (
                <iframe
                    ref={iframeRef}
                    src={iframeSrc}
                    title={`Netron Preview - ${filename}`}
                    className={styles.modelFrame}
                    style={{
                        opacity: loading ? 0 : 1
                    }}
                    sandbox="allow-scripts allow-same-origin allow-popups allow-downloads"
                />
            ) : (
                <div className="status-pane status-pane--filled status-pane--stacked status-pane--padded">
                    <div className={styles.tooLargeTitle}>{t('preview.specialized.netronTooLarge')}</div>
                    <div className={styles.tooLargeSize}>
                        {t('preview.specialized.fileSize')}: {formatBytes(fileSizeBytes || 0)} ({t('preview.specialized.limit')}: {formatBytes(MAX_BROWSER_NETRON_BYTES)})
                    </div>
                    <a
                        href={modelUrl}
                        download={resolvedIdentifier}
                        className={styles.downloadLink}
                    >
                        {t('preview.specialized.downloadModel')}
                    </a>
                </div>
            )}
        </div>
    );
};

export default NetronPreview;
