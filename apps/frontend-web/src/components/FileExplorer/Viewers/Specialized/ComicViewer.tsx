import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, BookOpen, ChevronLeft, ChevronRight, Columns2, Grid3x3, Loader2, Square } from 'lucide-react';
import { buildArchiveExtractUrl, buildArchiveListUrl } from '../Common/fileUrls';
import { apiFetch, apiFetchOptional } from '../../../../lib/api';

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

    // Keyboard navigation; arrow direction follows reading direction
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'ArrowLeft') {
                e.stopPropagation();
                if (rightToLeft) goForward(); else goBack();
            } else if (e.key === 'ArrowRight') {
                e.stopPropagation();
                if (rightToLeft) goBack(); else goForward();
            }
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [goForward, goBack, rightToLeft]);

    const visibleIndices = useMemo(() => {
        const indices = [];
        for (let i = 0; i < pagesPerView; i++) {
            if (pageIndex + i < pages.length) indices.push(pageIndex + i);
        }
        return rightToLeft ? indices.slice().reverse() : indices;
    }, [pageIndex, pagesPerView, pages.length, rightToLeft]);

    if (loading) {
        return (
            <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)', gap: '12px', background: '#111' }}>
                <Loader2 size={24} className="animate-spin" />
                <span>{t('preview.loadingPreview')}</span>
            </div>
        );
    }

    if (error) {
        return (
            <div style={{ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)', gap: '12px', background: '#111' }}>
                <AlertCircle size={32} />
                <span>{error}</span>
            </div>
        );
    }

    const navButtonStyle: React.CSSProperties = {
        position: 'absolute', top: 0, bottom: 0, width: '25%', border: 'none',
        background: 'transparent', cursor: 'pointer', zIndex: 2, color: 'transparent',
    };

    return (
        <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', background: '#111' }}>
            {!compact && (
                <div style={{ height: '40px', flexShrink: 0, borderBottom: '1px solid #333', background: '#252526', display: 'flex', alignItems: 'center', padding: '0 12px', gap: '8px', color: '#ccc', fontSize: '13px' }}>
                    <BookOpen size={16} />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '30%' }}>{filename}</span>
                    <span style={{ color: 'var(--text-muted)' }}>
                        {pageIndex + 1}{pagesPerView > 1 && pageIndex + 1 < pages.length ? `-${pageIndex + 2}` : ''} / {pages.length}
                    </span>
                    <div style={{ flex: 1 }} />
                    <button
                        onClick={() => setLayout(l => (l === 'single' ? 'spread' : 'single'))}
                        title={t('preview.comic.toggleSpread', '見開き切替')}
                        style={{ background: 'transparent', border: 'none', color: layout === 'spread' ? 'var(--accent-primary)' : '#ccc', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '4px' }}
                    >
                        {layout === 'spread' ? <Columns2 size={16} /> : <Square size={16} />}
                    </button>
                    <button
                        onClick={() => setRightToLeft(v => !v)}
                        title={t('preview.comic.readingDirection', '読む方向 (右→左 / 左→右)')}
                        style={{ background: 'transparent', border: 'none', color: '#ccc', cursor: 'pointer', fontSize: '12px', fontWeight: 600 }}
                    >
                        {rightToLeft ? '←' : '→'}
                    </button>
                    <button
                        onClick={() => setShowThumbnails(v => !v)}
                        title={t('preview.comic.thumbnails', 'サムネイル一覧')}
                        style={{ background: 'transparent', border: 'none', color: showThumbnails ? 'var(--accent-primary)' : '#ccc', cursor: 'pointer', display: 'flex' }}
                    >
                        <Grid3x3 size={16} />
                    </button>
                </div>
            )}

            <div style={{ flex: 1, position: 'relative', overflow: 'hidden', minHeight: 0 }}>
                {showThumbnails && !compact ? (
                    <div style={{ height: '100%', overflowY: 'auto', display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(120px, 1fr))', gap: '8px', padding: '12px' }}>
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
                        <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 0 }}>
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
                                    <div key={i} style={{ width: pagesPerView === 2 ? '40%' : '60%', height: '80%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
                                        <Loader2 size={24} className="animate-spin" />
                                    </div>
                                )
                            ))}
                        </div>
                        {!compact && pages.length > 1 && (
                            <div style={{ position: 'absolute', bottom: '8px', left: '50%', transform: 'translateX(-50%)', display: 'flex', alignItems: 'center', gap: '12px', background: 'rgba(0,0,0,0.6)', borderRadius: '20px', padding: '4px 12px', zIndex: 3 }}>
                                <button onClick={rightToLeft ? goForward : goBack} style={{ background: 'transparent', border: 'none', color: '#fff', cursor: 'pointer', display: 'flex' }}>
                                    <ChevronLeft size={18} />
                                </button>
                                <input
                                    type="range"
                                    min={0}
                                    max={Math.max(pages.length - 1, 0)}
                                    value={pageIndex}
                                    onChange={e => setPageIndex(clampIndex(Number(e.target.value)))}
                                    style={{ width: '160px', direction: rightToLeft ? 'rtl' : 'ltr' }}
                                />
                                <button onClick={rightToLeft ? goBack : goForward} style={{ background: 'transparent', border: 'none', color: '#fff', cursor: 'pointer', display: 'flex' }}>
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
                cursor: 'pointer', borderRadius: '6px', overflow: 'hidden', aspectRatio: '3/4',
                border: active ? '2px solid var(--accent-primary)' : '1px solid rgba(255,255,255,0.1)',
                background: '#1a1a1a', display: 'flex', alignItems: 'center', justifyContent: 'center', position: 'relative',
            }}
        >
            {url ? (
                <img src={url} alt={`page ${index + 1}`} style={{ width: '100%', height: '100%', objectFit: 'cover' }} loading="lazy" />
            ) : (
                <Loader2 size={16} className="animate-spin" style={{ color: 'var(--text-muted)' }} />
            )}
            <span style={{ position: 'absolute', bottom: '2px', right: '4px', fontSize: '11px', color: '#fff', background: 'rgba(0,0,0,0.6)', borderRadius: '4px', padding: '0 4px' }}>
                {index + 1}
            </span>
        </div>
    );
};

export default ComicViewer;
