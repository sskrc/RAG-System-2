import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BookOpen, ChevronLeft, ChevronRight, Columns2, Grid3x3, Loader2, Square } from 'lucide-react';
import { buildArchiveExtractUrl, buildArchiveListUrl } from '../Common/fileUrls';
import { apiFetch, apiFetchOptional } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';
import { useShortcutScope, useShortcuts } from '../../../../shortcuts';

interface ComicViewerProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
    compact?: boolean;
}

interface ArchiveEntryDto {
    name: string;
    is_dir: boolean;
    size: number;
}

const IMAGE_EXT_RE = /\.(png|jpe?g|jfif|gif|webp|avif|bmp)$/i;

// Natural sort so "page2" comes before "page10"
const naturalCompare = (a: string, b: string) =>
    a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

type ViewLayout = 'single' | 'spread';

const ComicViewer: React.FC<ComicViewerProps> = ({ fileUuid, filename, shareToken, compact = false }) => {
    const { t } = useTranslation();
    const [pages, setPages] = useState<string[]>([]);
    const [pageIndex, setPageIndex] = useState(0);
    const [layout, setLayout] = useState<ViewLayout>('single');
    const [rightToLeft, setRightToLeft] = useState(true);
    const [showThumbnails, setShowThumbnails] = useState(false);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const blobCacheRef = useRef(new Map<string, Promise<string | null>>());
    const objectUrlsRef = useRef<string[]>([]);
    const [pageUrls, setPageUrls] = useState<Record<number, string>>({});

    // Load page list from the archive
    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setError(null);
        setPages([]);
        setPageIndex(0);
        setPageUrls({});
        blobCacheRef.current = new Map();

        (async () => {
            try {
                const res = await apiFetch(buildArchiveListUrl(fileUuid, shareToken));
                const entries: ArchiveEntryDto[] = await res.json();
                const imageEntries = entries
                    .filter(e => !e.is_dir && IMAGE_EXT_RE.test(e.name) && !/(^|\/)__MACOSX\//.test(e.name) && !/(^|\/)\./.test(e.name))
                    .map(e => e.name)
                    .sort(naturalCompare);
                if (cancelled) return;
                if (imageEntries.length === 0) {
                    setError(t('preview.comic.noPages', 'アーカイブ内に画像が見つかりませんでした'));
                } else {
                    setPages(imageEntries);
                }
            } catch (e) {
                if (!cancelled) setError(e instanceof Error ? e.message : String(e));
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();

        return () => { cancelled = true; };
    }, [fileUuid, shareToken, t]);

    // Revoke object URLs on unmount
    useEffect(() => () => {
        objectUrlsRef.current.forEach(url => URL.revokeObjectURL(url));
        objectUrlsRef.current = [];
    }, []);

    const fetchPage = useCallback(async (entryName: string): Promise<string | null> => {
        const cache = blobCacheRef.current;
        const cached = cache.get(entryName);
        if (cached) return cached;

        const promise = (async () => {
            try {
                const res = await apiFetchOptional(buildArchiveExtractUrl(fileUuid, entryName, shareToken));
                if (!res) return null;
                const blob = await res.blob();
                const url = URL.createObjectURL(blob);
                objectUrlsRef.current.push(url);
                return url;
            } catch {
                return null;
            }
        })();
        cache.set(entryName, promise);
        return promise;
    }, [fileUuid, shareToken]);

    const pagesPerView = layout === 'spread' && !compact ? 2 : 1;

    // Fetch current view + prefetch neighbours
    useEffect(() => {
        if (pages.length === 0) return;
        let cancelled = false;

        const wanted: number[] = [];
        for (let i = pageIndex - pagesPerView; i < pageIndex + pagesPerView * 3; i++) {
            if (i >= 0 && i < pages.length) wanted.push(i);
        }

        wanted.forEach(i => {
            void fetchPage(pages[i]).then(url => {
                if (!cancelled && url) {
                    setPageUrls(prev => (prev[i] === url ? prev : { ...prev, [i]: url }));
                }
            });
        });

        return () => { cancelled = true; };
    }, [pages, pageIndex, pagesPerView, fetchPage]);

    const clampIndex = useCallback(
        (idx: number) => Math.min(Math.max(idx, 0), Math.max(pages.length - 1, 0)),
        [pages.length]
    );

    const goForward = useCallback(() => setPageIndex(i => clampIndex(i + pagesPerView)), [clampIndex, pagesPerView]);
    const goBack = useCallback(() => setPageIndex(i => clampIndex(i - pagesPerView)), [clampIndex, pagesPerView]);

    // ←/→ turn pages, following the reading direction. They take over the
    // overlay's preview.prev / preview.next from a second `preview` scope
    // (mounted later, so asked first), the way the image zoom does. This was
    // a window capture listener that stopped every arrow, so the pages turned
    // while the user typed in the preview's AI chat (PA-261); the registry's
    // focus rules now keep a text field's arrows in the field. Not in the
    // sidebar (compact): there the arrows belong to the file list.
    const pageScope = useShortcutScope('preview', { enabled: !compact });
    useShortcuts(pageScope, {
        'preview.prev': () => { if (rightToLeft) goForward(); else goBack(); },
        'preview.next': () => { if (rightToLeft) goBack(); else goForward(); },
    });

    const visibleIndices = useMemo(() => {
        const indices = [];
        for (let i = 0; i < pagesPerView; i++) {
            if (pageIndex + i < pages.length) indices.push(pageIndex + i);
        }
        return rightToLeft ? indices.slice().reverse() : indices;
    }, [pageIndex, pagesPerView, pages.length, rightToLeft]);

    if (loading) {
        return (
            <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>
        );
    }

    if (error) {
        return (
            <StatusPane tone="error" padded={false}>{error}</StatusPane>
        );
    }

    const navButtonStyle: React.CSSProperties = {
        position: 'absolute', top: 0, bottom: 0, width: '25%', border: 'none',
        background: 'transparent', cursor: 'pointer', zIndex: 2, color: 'transparent',
    };

    return (
        <div className="vw-shell">
            {!compact && (
                <div className="vw-bar">
                    <BookOpen size={16} />
                    <span className="vw-bar-title">{filename}</span>
                    <span className="vw-bar-note">
                        {pageIndex + 1}{pagesPerView > 1 && pageIndex + 1 < pages.length ? `-${pageIndex + 2}` : ''} / {pages.length}
                    </span>
                    {/* The bar is chrome, so these are the app's own icon buttons and
                        `.is-active` is what holds a toggle lit. The "on" state was an
                        inline `color`, which is the thing that leaves a class's hover
                        unreachable - none of the three had any colour feedback. */}
                    <div className="vw-bar-actions">
                        <button
                            onClick={() => setLayout(l => (l === 'single' ? 'spread' : 'single'))}
                            title={t('preview.comic.toggleSpread', '見開き切替')}
                            className={`ui-icon-button${layout === 'spread' ? ' is-active' : ''}`}
                        >
                            {layout === 'spread' ? <Columns2 size={16} /> : <Square size={16} />}
                        </button>
                        <button
                            onClick={() => setRightToLeft(v => !v)}
                            title={t('preview.comic.readingDirection', '読む方向 (右→左 / 左→右)')}
                            className="ui-icon-button"
                            style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)' }}
                        >
                            {rightToLeft ? '←' : '→'}
                        </button>
                        <button
                            onClick={() => setShowThumbnails(v => !v)}
                            title={t('preview.comic.thumbnails', 'サムネイル一覧')}
                            className={`ui-icon-button${showThumbnails ? ' is-active' : ''}`}
                        >
                            <Grid3x3 size={16} />
                        </button>
                    </div>
                </div>
            )}

            <div style={{ flex: 1, position: 'relative', overflow: 'hidden', minHeight: 0 }}>
                {showThumbnails && !compact ? (
                    // The strip is chrome - a list the application draws about the
                    // file - so it takes the viewer ground and follows the theme,
                    // unlike the reading stage below it.
                    <div className="vw-ground vw-scroll" style={{ height: '100%', overflowY: 'auto', display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(120px, 1fr))', gap: 'var(--space-4)', padding: 'var(--space-5)' }}>
                        {pages.map((name, i) => (
                            <ThumbnailCell
                                key={name}
                                index={i}
                                active={i === pageIndex}
                                url={pageUrls[i]}
                                onVisible={() => {
                                    void fetchPage(name).then(url => {
                                        if (url) setPageUrls(prev => (prev[i] === url ? prev : { ...prev, [i]: url }));
                                    });
                                }}
                                onClick={() => { setPageIndex(i); setShowThumbnails(false); }}
                            />
                        ))}
                    </div>
                ) : (
                    <>
                        <button
                            onClick={rightToLeft ? goForward : goBack}
                            style={{ ...navButtonStyle, left: 0 }}
                            aria-label={rightToLeft ? t('preview.comic.nextPage', '次のページ') : t('preview.comic.prevPage', '前のページ')}
                        />
                        <button
                            onClick={rightToLeft ? goBack : goForward}
                            style={{ ...navButtonStyle, right: 0 }}
                            aria-label={rightToLeft ? t('preview.comic.prevPage', '前のページ') : t('preview.comic.nextPage', '次のページ')}
                        />
                        {/* The page is media: its ground is `--media-ground`, fixed in
                            every theme, because a comic page is judged against a
                            constant the way a print is judged on a light box - and it
                            is why every control floating on it below is on-media
                            rather than chrome. `.status-pane--filled` was painting it
                            `--viewer-canvas`, which follows the app instead. The two
                            lengths are the fill a non-flex parent needs. */}
                        <div className="vw-stage" style={{ width: '100%', height: '100%' }}>
                            {visibleIndices.map(i => (
                                pageUrls[i] ? (
                                    <img
                                        key={i}
                                        src={pageUrls[i]}
                                        alt={`page ${i + 1}`}
                                        style={{ maxWidth: pagesPerView === 2 ? '50%' : '100%', maxHeight: '100%', objectFit: 'contain', userSelect: 'none' }}
                                        draggable={false}
                                    />
                                ) : (
                                    // On the stage, so on-media ink: `--text-muted`
                                    // inverts to near-black in the light theme, over a
                                    // ground that stays black either way.
                                    <div key={i} style={{ width: pagesPerView === 2 ? '40%' : '60%', height: '80%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--on-media-text-muted)' }}>
                                        <Loader2 size={24} className="animate-spin" />
                                    </div>
                                )
                            ))}
                        </div>
                        {!compact && pages.length > 1 && (
                            <div className="vw-plate vw-plate--bottom" style={{ zIndex: 3 }}>
                                <button onClick={rightToLeft ? goForward : goBack} className="vw-media-btn">
                                    <ChevronLeft size={18} />
                                </button>
                                {/* On a plate over the page, so the filled half of the
                                    slider is `--on-media-accent`: `--accent-primary`
                                    inverts to a dark indigo the plate swallows, and the
                                    browser default follows the app's colour-scheme
                                    rather than what is behind it. */}
                                <input
                                    type="range"
                                    min={0}
                                    max={Math.max(pages.length - 1, 0)}
                                    value={pageIndex}
                                    onChange={e => setPageIndex(clampIndex(Number(e.target.value)))}
                                    style={{ width: '160px', direction: rightToLeft ? 'rtl' : 'ltr', accentColor: 'var(--on-media-accent)' }}
                                />
                                <button onClick={rightToLeft ? goBack : goForward} className="vw-media-btn">
                                    <ChevronRight size={18} />
                                </button>
                            </div>
                        )}
                    </>
                )}
            </div>
        </div>
    );
};

const ThumbnailCell: React.FC<{
    index: number;
    active: boolean;
    url?: string;
    onVisible: () => void;
    onClick: () => void;
}> = ({ index, active, url, onVisible, onClick }) => {
    const ref = useRef<HTMLDivElement>(null);
    const notifiedRef = useRef(false);

    useEffect(() => {
        const el = ref.current;
        if (!el) return;
        const observer = new IntersectionObserver(entries => {
            if (entries.some(e => e.isIntersecting) && !notifiedRef.current) {
                notifiedRef.current = true;
                onVisible();
                observer.disconnect();
            }
        });
        observer.observe(el);
        return () => observer.disconnect();
    }, [onVisible]);

    return (
        <div
            ref={ref}
            onClick={onClick}
            style={{
                cursor: 'pointer', borderRadius: 'var(--radius-1)', overflow: 'hidden', aspectRatio: '3/4',
                border: active ? '2px solid var(--accent-primary)' : '1px solid var(--border-color)',
                // A tile in the chrome strip, not a stage: `--surface-color` keeps it
                // one step LIGHTER than the ground it sits on in both themes, which is
                // the raised-tile relationship the hand-written #1a1a1a on #111 had.
                background: 'var(--surface-color)', display: 'flex', alignItems: 'center', justifyContent: 'center', position: 'relative',
            }}
        >
            {url ? (
                <img src={url} alt={`page ${index + 1}`} style={{ width: '100%', height: '100%', objectFit: 'cover' }} loading="lazy" />
            ) : (
                <Loader2 size={16} className="animate-spin" style={{ color: 'var(--text-muted)' }} />
            )}
            {/* The chip is drawn ON the page's own pixels even though the strip
                around it is chrome, so it takes the on-media plate and ink rather
                than `--text-primary`, which would invert to near-black over a dark
                panel of artwork. Too small for `.vw-plate`'s padding, gap and
                blur, so it names the tokens directly. */}
            <span style={{ position: 'absolute', bottom: '2px', right: '4px', fontSize: 'var(--text-2)', color: 'var(--on-media-text)', background: 'var(--on-media-plate)', borderRadius: 'var(--radius-1)', padding: '0 var(--space-2)' }}>
                {index + 1}
            </span>
        </div>
    );
};

export default ComicViewer;
