import React, { useEffect, useState } from 'react';
import { ExternalLink, Loader2, AlertCircle, FileText } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useFileUrls } from '../Common/ShareContext';
import { apiFetch } from '../../../../lib/api';
import styles from './UrlPreview.module.css';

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
        <div className={styles.urlPane} style={{
            padding: compact ? 'var(--space-4)' : 'var(--space-7)'
        }}>
            {/* `.glass` already declares this card's surface, border and
                radius; all three were written out inline on top of it. */}
            <div className={`glass ${styles.linkCard}`} style={{
                padding: compact ? 'var(--space-6)' : 'var(--space-9)'
            }}>
                <div className={styles.iconArea} style={{ marginBottom: compact ? 'var(--space-5)' : 'var(--space-8)' }}>
                    <ExternalLink size={compact ? 32 : 64} className={styles.linkIcon} />
                </div>

                <h3 className={styles.fileTitle} style={{ fontSize: compact ? 'var(--text-3)' : 'var(--text-5)' }}>
                    {filename}
                </h3>

                {url ? (
                    <>
                        {!compact && (
                            <p className={styles.urlText}>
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
                            className={`ui-primary-action ${styles.openLink}`}
                            style={{
                                padding: compact ? 'var(--space-3) var(--space-5)' : 'var(--space-5) var(--space-8)',
                                fontSize: compact ? 'var(--text-2)' : 'var(--text-4)'
                            }}
                            onMouseOver={(e) => e.currentTarget.style.transform = 'translateY(-2px)'}
                            onMouseOut={(e) => e.currentTarget.style.transform = 'translateY(0)'}
                        >
                            <ExternalLink size={compact ? 14 : 18} />
                            {t('common.open') || '開く'}
                        </a>
                    </>
                ) : (
                    <div className={styles.missingUrl}>
                        <p className={styles.missingUrlNote}>
                            {t('preview.urlNotFound') || 'URLが見つかりませんでした。'}
                        </p>
                    </div>
                )}
            </div>

            {!compact && rawContent && (
                <div className={styles.rawSection}>
                    <div className={styles.rawHeader}>
                        <FileText size={14} />
                        <span className={styles.rawLabel}>{t('preview.rawContent') || 'ファイルの内容'}</span>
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
                    <pre className={`vw-code vw-scroll ${styles.rawContent}`}>
                        {rawContent}
                    </pre>
                </div>
            )}
        </div>
    );
};

export default UrlPreview;
