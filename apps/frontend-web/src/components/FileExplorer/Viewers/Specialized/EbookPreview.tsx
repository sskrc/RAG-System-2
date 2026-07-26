import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, BookOpen, ChevronLeft, ChevronRight, Loader2 } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';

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
                const res = await fetch(buildContentUrl(fileUuid, shareToken));
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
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
        background: 'rgba(255,255,255,0.06)',
        border: '1px solid rgba(255,255,255,0.12)',
        borderRadius: '8px',
        color: '#ddd',
        cursor: 'pointer',
        display: 'flex',
        alignItems: 'center',
        padding: '6px 10px',
    };

    return (
        <div style={{ height: '100%', display: 'flex', flexDirection: 'column', background: '#1e1e2e' }}>
            <div style={{ flexShrink: 0, display: 'flex', alignItems: 'center', gap: '8px', padding: compact ? '8px 12px' : '10px 16px', borderBottom: '1px solid rgba(255,255,255,0.1)', background: '#252533', color: '#fff' }}>
                <BookOpen size={16} style={{ flexShrink: 0 }} />
                <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                    {title || filename}
                </span>
                {location && <span style={{ color: 'var(--text-muted)', fontSize: '12px', flexShrink: 0 }}>{location}</span>}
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
                    <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '12px', color: 'var(--text-muted)', background: '#1e1e2e' }}>
                        <Loader2 size={24} className="animate-spin" />
                        <span>{t('preview.loadingPreview')}</span>
                    </div>
                )}
                {error && (
                    <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '12px', color: 'var(--text-muted)', background: '#1e1e2e', padding: '24px', textAlign: 'center' }}>
                        <AlertCircle size={32} />
                        <span>{error}</span>
                    </div>
                )}
            </div>
        </div>
    );
};

export default EbookPreview;
