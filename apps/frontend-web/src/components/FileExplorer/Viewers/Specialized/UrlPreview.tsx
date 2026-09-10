import React, { useEffect, useState } from 'react';
import { ExternalLink, Loader2, AlertCircle, FileText } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useFileUrls } from '../Common/ShareContext';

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
                const response = await fetch(contentUrl(fileUuid));
                if (!response.ok) throw new Error('Failed to fetch file content');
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
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: 'var(--text-muted)', minHeight: compact ? '100px' : '200px' }}>
                <Loader2 className="animate-spin" size={compact ? 20 : 32} />
                {!compact && <span style={{ marginLeft: '12px' }}>{t('common.loading')}</span>}
            </div>
        );
    }

    if (error) {
        return (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', color: 'var(--error-color)', padding: '20px', minHeight: compact ? '100px' : '200px' }}>
                <AlertCircle size={compact ? 24 : 48} />
                {!compact && <p style={{ marginTop: '12px' }}>{error}</p>}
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
            padding: compact ? '10px' : '20px',
            textAlign: 'center',
            overflow: 'auto'
        }}>
            <div className="glass" style={{
                padding: compact ? '16px' : '32px',
                borderRadius: '16px',
                maxWidth: '600px',
                width: '100%',
                background: 'rgba(255,255,255,0.03)',
                border: '1px solid rgba(255,255,255,0.1)'
            }}>
                <div style={{ marginBottom: compact ? '12px' : '24px', color: 'var(--accent-primary)' }}>
                    <ExternalLink size={compact ? 32 : 64} style={{ margin: '0 auto' }} />
                </div>

                <h3 style={{ fontSize: compact ? '14px' : '20px', fontWeight: 600, marginBottom: '8px', wordBreak: 'break-all' }}>
                    {filename}
                </h3>

                {url ? (
                    <>
                        {!compact && (
                            <p style={{
                                fontSize: '14px',
                                color: 'var(--text-muted)',
                                wordBreak: 'break-all',
                                marginBottom: '24px',
                                padding: '12px',
                                background: 'rgba(0,0,0,0.2)',
                                borderRadius: '8px'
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
                                gap: '8px',
                                padding: compact ? '6px 12px' : '12px 24px',
                                borderRadius: '8px',
                                fontSize: compact ? '12px' : '15px',
                                textDecoration: 'none',
                                fontWeight: 500,
                                background: 'var(--accent-primary)',
                                color: 'white',
                                transition: 'all 0.2s',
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
                    <div style={{ textAlign: 'left', marginTop: '16px' }}>
                        <p style={{ fontSize: '14px', color: 'var(--text-muted)', marginBottom: '8px' }}>
                            {t('preview.urlNotFound') || 'URLが見つかりませんでした。'}
                        </p>
                    </div>
                )}
            </div>

            {!compact && rawContent && (
                <div style={{ marginTop: '24px', textAlign: 'left', width: '100%', maxWidth: '600px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--text-muted)', marginBottom: '8px' }}>
                        <FileText size={14} />
                        <span style={{ fontSize: '12px' }}>{t('preview.rawContent') || 'ファイルの内容'}</span>
                    </div>
                    <pre style={{
                        fontSize: '11px',
                        background: 'rgba(0,0,0,0.2)',
                        padding: '12px',
                        borderRadius: '8px',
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
