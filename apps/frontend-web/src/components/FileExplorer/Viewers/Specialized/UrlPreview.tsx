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
                {!compact && <span>{t('common.loading')}</span>}
            </div>
        );
    }

    if (error) {
        return (
            <div className="status-pane status-pane--filled status-pane--stacked status-pane--padded status-pane--error" style={{ minHeight: compact ? '100px' : '200px' }}>
                <AlertCircle size={compact ? 24 : 48} />
                {!compact && <p>{error}</p>}
            </div>
        );
    }

    return (
        // No ground of its own, deliberately: `compact` renders this pane inside
        // the sidebar, where whatever surface it was dropped onto has to show
        // through. `.vw-ground` / `.vw-shell` would paint `--viewer-canvas` over
        // it in both modes.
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
            {/* `.glass` already declares this card's surface, border and
                radius; all three were written out inline on top of it. */}
            <div className="glass" style={{
                padding: compact ? 'var(--space-6)' : 'var(--space-9)',
                maxWidth: '600px',
                width: '100%'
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
                                // A well cut into the card, which is what the
                                // hand-written black wash was in the dark
                                // theme; in light it was a black smear over a
                                // white card with light-grey text on it.
                                background: 'var(--bar-sunken)',
                                borderRadius: 'var(--radius-2)'
                            }}>
                                {url}
                            </p>
                        )}
                        {/* The app's primary action: `.ui-primary-action` owns
                            the accent fill, the label color, the accent-tinted
                            shadow and the brightness hover that the hand-written
                            block wrote out (down to `color: 'white'`, which is
                            `--text-on-accent`). Only the two sizes that differ
                            by `compact`, and the `<a>`'s underline, stay inline;
                            neither is a property the class touches on :hover.
                            The lift handlers set `transform`, which the class
                            has no rule for, so they keep their own affordance. */}
                        <a
                            href={url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="ui-primary-action"
                            style={{
                                padding: compact ? 'var(--space-3) var(--space-5)' : 'var(--space-5) var(--space-8)',
                                fontSize: compact ? 'var(--text-2)' : 'var(--text-4)',
                                textDecoration: 'none'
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
                    {/* The raw bytes of the .url file: the file speaking, not
                        the app, so it is the shared code listing - `.vw-code`
                        for the mono face and `--syntax-plain` ink, `.vw-scroll`
                        for the thumb. The hand-written half-transparent white
                        ink was invisible on a light ground.

                        Not `.vw-code--pane`: that ground is `--code-bg`, which
                        is the same value as the viewer canvas this block sits
                        on, so the listing would stop reading as a well. The
                        wash stays a sunken tint, matching the URL block above -
                        `--bar-sunken` rather than the hand-written black, which
                        was a smear on a light card. */}
                    <pre className="vw-code vw-scroll" style={{
                        background: 'var(--bar-sunken)',
                        padding: 'var(--space-5)',
                        borderRadius: 'var(--radius-2)',
                        overflow: 'auto',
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
