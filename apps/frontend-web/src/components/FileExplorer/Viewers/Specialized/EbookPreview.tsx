import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BookOpen, ChevronLeft, ChevronRight } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';

// E-book reader for MOBI / AZW / AZW3 / FB2 via foliate-js.
// EPUB keeps its dedicated viewer; this covers the remaining formats
// through the <foliate-view> custom element (paginated renderer).

interface EbookPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
    compact?: boolean;
}

interface FoliateView extends HTMLElement {
    open: (file: File) => Promise<void>;
    goLeft: () => Promise<void> | void;
    goRight: () => Promise<void> | void;
    close: () => void;
    book?: { metadata?: { title?: unknown } };
}

const bookTitleOf = (view: FoliateView): string | null => {
    const title = view.book?.metadata?.title;
    if (!title) return null;
    if (typeof title === 'string') return title;
    if (typeof title === 'object') {
        const values = Object.values(title as Record<string, string>);
        return values[0] || null;
    }
    return null;
};

const EbookPreview: React.FC<EbookPreviewProps> = ({ fileUuid, filename, shareToken, compact = false }) => {
    const { t } = useTranslation();
    const containerRef = useRef<HTMLDivElement>(null);
    const viewRef = useRef<FoliateView | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [title, setTitle] = useState<string | null>(null);
    const [location, setLocation] = useState<string | null>(null);

    useEffect(() => {
        const container = containerRef.current;
        if (!container) return;

        let cancelled = false;
        setLoading(true);
        setError(null);
        setTitle(null);
        setLocation(null);

        (async () => {
            try {
                // Registers the <foliate-view> custom element on first import
                await import('foliate-js/view.js');
                const res = await apiFetch(buildContentUrl(fileUuid, shareToken));
                const blob = await res.blob();
                if (cancelled) return;

                const view = document.createElement('foliate-view') as FoliateView;
                view.style.width = '100%';
                view.style.height = '100%';
                view.style.display = 'block';
                view.addEventListener('relocate', (event) => {
                    const detail = (event as CustomEvent).detail;
                    const fraction = typeof detail?.fraction === 'number' ? detail.fraction : null;
                    if (fraction !== null) setLocation(`${Math.round(fraction * 100)}%`);
                });
                container.appendChild(view);
                viewRef.current = view;

                await view.open(new File([blob], filename));
                if (cancelled) return;
                setTitle(bookTitleOf(view));
                await view.goRight();
                setLoading(false);
            } catch (e) {
                if (!cancelled) {
                    setError(e instanceof Error ? e.message : String(e));
                    setLoading(false);
                }
            }
        })();

        return () => {
            cancelled = true;
            try { viewRef.current?.close(); } catch { /* already closed */ }
            viewRef.current?.remove();
            viewRef.current = null;
        };
    }, [fileUuid, shareToken, filename]);

    const navButtonStyle: React.CSSProperties = {
        background: 'var(--surface-hover)',
        border: '1px solid rgba(255,255,255,0.12)',
        borderRadius: 'var(--radius-2)',
        color: '#ddd',
        cursor: 'pointer',
        display: 'flex',
        alignItems: 'center',
        padding: 'var(--space-3) var(--space-4)',
    };

    return (
        <div style={{ height: '100%', display: 'flex', flexDirection: 'column', background: 'var(--viewer-canvas)' }}>
            <div style={{ flexShrink: 0, display: 'flex', alignItems: 'center', gap: 'var(--space-4)', padding: compact ? 'var(--space-4) var(--space-5)' : 'var(--space-4) var(--space-6)', borderBottom: '1px solid var(--border-color)', background: '#252533', color: '#fff' }}>
                <BookOpen size={16} style={{ flexShrink: 0 }} />
                <span className="ui-text-ellipsis" style={{ fontWeight: 'var(--weight-semibold)', flex: 1 }}>
                    {title || filename}
                </span>
                {location && <span style={{ color: 'var(--text-muted)', fontSize: 'var(--text-2)', flexShrink: 0 }}>{location}</span>}
                <button onClick={() => void viewRef.current?.goLeft()} style={navButtonStyle} aria-label={t('preview.ebook.prevPage', '前のページ')}>
                    <ChevronLeft size={16} />
                </button>
                <button onClick={() => void viewRef.current?.goRight()} style={navButtonStyle} aria-label={t('preview.ebook.nextPage', '次のページ')}>
                    <ChevronRight size={16} />
                </button>
            </div>
            <div style={{ flex: 1, minHeight: 0, position: 'relative', background: '#fff' }}>
                <div ref={containerRef} style={{ position: 'absolute', inset: 0 }} />
                {loading && (
                    <StatusPane tone="loading" overlay>{t('preview.loadingPreview')}</StatusPane>
                )}
                {error && (
                    <StatusPane tone="error" overlay>{error}</StatusPane>
                )}
            </div>
        </div>
    );
};

export default EbookPreview;
