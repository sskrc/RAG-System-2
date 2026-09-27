import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BookOpen, ChevronLeft, ChevronRight } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';
import { sanitizeBookSections } from '../../../../utils/bookSanitize';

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

interface FoliateBook {
    sections?: { load?: () => Promise<string> | string; unload?: () => void }[];
    metadata?: { title?: unknown };
}

interface FoliateView extends HTMLElement {
    open: (book: File | FoliateBook) => Promise<void>;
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
                const { makeBook } = (await import('foliate-js/view.js')) as {
                    makeBook: (file: File) => Promise<FoliateBook>;
                };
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

                // The book is opened here rather than by view.open(file) so its
                // sections can be cleaned first: foliate renders author HTML
                // in a same-origin iframe with scripts allowed.
                const book = await makeBook(new File([blob], filename));
                if (cancelled) return;
                sanitizeBookSections(book);
                await view.open(book);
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

    return (
        <div className="vw-shell">
            {/* The strip over the reader is ordinary viewer chrome, so it follows
                the theme; only the padding stays here, because a compact slot
                needs the tighter gutter the bar was already written with. */}
            <div className="vw-bar" style={{ padding: compact ? 'var(--space-4) var(--space-5)' : 'var(--space-4) var(--space-6)' }}>
                <BookOpen size={16} style={{ flexShrink: 0 }} />
                <span className="vw-bar-title">
                    {title || filename}
                </span>
                {location && <span className="vw-bar-note">{location}</span>}
                <button onClick={() => void viewRef.current?.goLeft()} className="ui-icon-button ui-icon-button--framed" aria-label={t('preview.ebook.prevPage', '前のページ')}>
                    <ChevronLeft size={16} />
                </button>
                <button onClick={() => void viewRef.current?.goRight()} className="ui-icon-button ui-icon-button--framed" aria-label={t('preview.ebook.nextPage', '次のページ')}>
                    <ChevronRight size={16} />
                </button>
            </div>
            {/* foliate-js paginates the book onto its own white page, and the app
                does not repaint somebody else's document - so this region is a
                theme island (`data-theme="light"`, which every token below it
                resolves against) rather than the hand-written #fff it replaces.
                The status panes inside it then cover the page in the same light
                values instead of a near-black one. */}
            <div className="vw-paper" data-theme="light" style={{ flex: 1, minHeight: 0, position: 'relative' }}>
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
