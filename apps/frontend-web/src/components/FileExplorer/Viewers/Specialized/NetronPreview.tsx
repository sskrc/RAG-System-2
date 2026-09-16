import React, { useRef, useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { buildContentUrl } from '../Common/fileUrls';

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
        <div style={{ width: '100%', height: '100%', position: 'relative', backgroundColor: '#111' }}>
            {loading && !tooLargeForInlinePreview && (
                <div style={{
                    position: 'absolute',
                    inset: 0,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    background: 'rgba(10, 10, 20, 0.8)',
                    backdropFilter: 'blur(8px)',
                    color: '#888',
                    zIndex: 10
                }}>
                    <div style={{
                        width: '40px',
                        height: '40px',
                        border: '3px solid var(--border-hairline)',
                        borderTopColor: 'var(--accent-primary)',
                        borderRadius: '50%',
                        animation: 'spin 1s linear infinite',
                        marginBottom: 'var(--space-6)'
                    }} />
                    <div style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-medium)', color: 'rgba(255,255,255,0.5)' }}>{t('preview.specialized.netronLoading')}</div>
                </div>
            )}

            {!tooLargeForInlinePreview ? (
                <iframe
                    ref={iframeRef}
                    src={iframeSrc}
                    title={`Netron Preview - ${filename}`}
                    style={{
                        width: '100%',
                        height: '100%',
                        border: 'none',
                        opacity: loading ? 0 : 1,
                        transition: 'opacity var(--duration-slow) var(--ease-standard)'
                    }}
                    sandbox="allow-scripts allow-same-origin allow-popups allow-downloads"
                />
            ) : (
                <div className="status-pane status-pane--filled status-pane--stacked status-pane--padded" style={{ color: '#d1d5db' }}>
                    <div style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-semibold)' }}>{t('preview.specialized.netronTooLarge')}</div>
                    <div style={{ fontSize: 'var(--text-2)', color: '#9ca3af' }}>
                        {t('preview.specialized.fileSize')}: {formatBytes(fileSizeBytes || 0)} ({t('preview.specialized.limit')}: {formatBytes(MAX_BROWSER_NETRON_BYTES)})
                    </div>
                    <a
                        href={modelUrl}
                        download={resolvedIdentifier}
                        style={{ color: 'var(--accent-primary)', textDecoration: 'none', fontSize: 'var(--text-3)' }}
                    >
                        {t('preview.specialized.downloadModel')}
                    </a>
                </div>
            )}

            <style>{`
                @keyframes spin {
                    to { transform: rotate(360deg); }
                }
            `}</style>
        </div>
    );
};

export default NetronPreview;
