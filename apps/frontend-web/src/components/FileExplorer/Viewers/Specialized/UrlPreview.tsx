import React, { useEffect, useState } from 'react';
import { ExternalLink, Loader2, AlertCircle, FileText } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useFileUrls } from '../Common/ShareContext';
import { apiFetch } from '../../../../lib/api';

interface UrlPreviewProps {
    fileUuid: string;
    filename: string;
    compact?: boolean;
    shareToken?: string;
}

const UrlPreview: React.FC<UrlPreviewProps> = ({ fileUuid, filename, compact = false, shareToken }) => {
    const { t } = useTranslation();
    const { contentUrl } = useFileUrls({ shareToken });
    const [url, setUrl] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [rawContent, setRawContent] = useState<string | null>(null);

    useEffect(() => {
        const fetchUrl = async () => {
            setLoading(true);
            try {
                const response = await apiFetch(contentUrl(fileUuid));
                const text = await response.text();
                setRawContent(text);

                // Parse standard .url format
                // [InternetShortcut]
                // URL=...
                const lines = text.split(/\r?\n/);
                let foundUrl = null;
                for (const line of lines) {
                    const trimmed = line.trim();
                    if (trimmed.toUpperCase().startsWith('URL=')) {
                        foundUrl = trimmed.substring(trimmed.indexOf('=') + 1).trim();
                        break;
                    }
                }

                if (foundUrl) {
                    setUrl(foundUrl);
                } else {
                    // Fallback: try to find anything that looks like a URL if it's not standard
                    const urlRegex = /(https?:\/\/[^\s"'<>]+)/g;
                    const match = text.match(urlRegex);
                    if (match) {
                        setUrl(match[0]);
                    }
                }
            } catch (err: any) {
                setError(err.message);
            } finally {
                setLoading(false);
            }
        };

        fetchUrl();
    }, [fileUuid, contentUrl]);

    if (loading) {
        return (
            <div className="status-pane status-pane--filled" style={{ minHeight: compact ? '100px' : '200px' }}>
                <Loader2 className="animate-spin" size={compact ? 20 : 32} />
                {!compact && <span style={{ marginLeft: 'var(--space-5)' }}>{t('common.loading')}</span>}
            </div>
        );
    }

    if (error) {
        return (
            <div className="status-pane status-pane--filled status-pane--stacked status-pane--padded status-pane--error" style={{ minHeight: compact ? '100px' : '200px' }}>
                <AlertCircle size={compact ? 24 : 48} />
                {!compact && <p style={{ marginTop: 'var(--space-5)' }}>{error}</p>}
            </div>
        );
    }

    return (
        <div style={{
            width: '100%',
            height: '100%',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: compact ? 'var(--space-4)' : 'var(--space-7)',
            textAlign: 'center',
            overflow: 'auto'
        }}>
            <div className="glass" style={{
                padding: compact ? 'var(--space-6)' : 'var(--space-9)',
                borderRadius: 'var(--radius-4)',
                maxWidth: '600px',
                width: '100%',
                background: 'rgba(255,255,255,0.03)',
                border: '1px solid rgba(255,255,255,0.1)'
            }}>
                <div style={{ marginBottom: compact ? 'var(--space-5)' : 'var(--space-8)', color: 'var(--accent-primary)' }}>
                    <ExternalLink size={compact ? 32 : 64} style={{ margin: '0 auto' }} />
                </div>

                <h3 style={{ fontSize: compact ? 'var(--text-3)' : 'var(--text-5)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-4)', wordBreak: 'break-all' }}>
                    {filename}
                </h3>

                {url ? (
                    <>
                        {!compact && (
                            <p style={{
                                fontSize: 'var(--text-3)',
                                color: 'var(--text-muted)',
                                wordBreak: 'break-all',
                                marginBottom: 'var(--space-8)',
                                padding: 'var(--space-5)',
                                background: 'rgba(0,0,0,0.2)',
                                borderRadius: 'var(--radius-2)'
                            }}>
                                {url}
                            </p>
                        )}
                        <a
                            href={url}
                            target="_blank"
                            rel="noopener noreferrer"
                            style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 'var(--space-4)',
                                padding: compact ? 'var(--space-3) var(--space-5)' : 'var(--space-5) var(--space-8)',
                                borderRadius: 'var(--radius-2)',
                                fontSize: compact ? 'var(--text-2)' : 'var(--text-4)',
                                textDecoration: 'none',
                                fontWeight: 'var(--weight-medium)',
                                background: 'var(--accent-primary)',
                                color: 'white',
                                transition: 'all var(--duration-base)',
                                boxShadow: '0 4px 15px rgba(99, 102, 241, 0.3)'
                            }}
                            onMouseOver={(e) => e.currentTarget.style.transform = 'translateY(-2px)'}
                            onMouseOut={(e) => e.currentTarget.style.transform = 'translateY(0)'}
                        >
                            <ExternalLink size={compact ? 14 : 18} />
                            {t('common.open') || '開く'}
                        </a>
                    </>
                ) : (
                    <div style={{ textAlign: 'left', marginTop: 'var(--space-6)' }}>
                        <p style={{ fontSize: 'var(--text-3)', color: 'var(--text-muted)', marginBottom: 'var(--space-4)' }}>
                            {t('preview.urlNotFound') || 'URLが見つかりませんでした。'}
                        </p>
                    </div>
                )}
            </div>

            {!compact && rawContent && (
                <div style={{ marginTop: 'var(--space-8)', textAlign: 'left', width: '100%', maxWidth: '600px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', color: 'var(--text-muted)', marginBottom: 'var(--space-4)' }}>
                        <FileText size={14} />
                        <span style={{ fontSize: 'var(--text-2)' }}>{t('preview.rawContent') || 'ファイルの内容'}</span>
                    </div>
                    <pre style={{
                        fontSize: 'var(--text-2)',
                        background: 'rgba(0,0,0,0.2)',
                        padding: 'var(--space-5)',
                        borderRadius: 'var(--radius-2)',
                        overflow: 'auto',
                        color: 'rgba(255,255,255,0.5)',
                        maxHeight: '200px'
                    }}>
                        {rawContent}
                    </pre>
                </div>
            )}
        </div>
    );
};

export default UrlPreview;
