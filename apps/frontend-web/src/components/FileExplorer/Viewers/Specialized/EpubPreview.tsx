import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import JSZip from 'jszip';
import { AlertCircle, BookOpen, ChevronLeft, ChevronRight, List, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { buildContentUrl } from '../Common/fileUrls';
import { PAPER } from '../Common/viewerPalette';
import { apiFetch } from '../../../../lib/api';

interface EpubPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
    compact?: boolean;
}

interface ManifestItem {
    id: string;
    href: string;
    fullPath: string;
    mediaType: string;
    properties: string;
}

interface Chapter {
    id: string;
    href: string;
    fullPath: string;
    label: string;
}

interface TocItem {
    label: string;
    href: string;
    fullPath: string;
    hash: string;
    depth: number;
    chapterIndex: number;
}

interface EpubBook {
    title: string;
    creator: string;
    opfDir: string;
    chapters: Chapter[];
    toc: TocItem[];
}

type ResourceCache = Map<string, Promise<string | null>>;

const isExternalUrl = (value: string) =>
    /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(value.trim());

const dirname = (path: string) => {
    const index = path.lastIndexOf('/');
    return index >= 0 ? path.slice(0, index) : '';
};

const basename = (path: string) => {
    const cleanPath = path.split('#')[0].split('?')[0];
    const name = cleanPath.split('/').filter(Boolean).pop() || cleanPath || 'Chapter';
    try {
        return decodeURIComponent(name);
    } catch {
        return name;
    }
};

const splitHref = (href: string) => {
    const trimmed = href.trim().replace(/\\/g, '/');
    const hashIndex = trimmed.indexOf('#');
    const beforeHash = hashIndex >= 0 ? trimmed.slice(0, hashIndex) : trimmed;
    const hash = hashIndex >= 0 ? trimmed.slice(hashIndex + 1) : '';
    const queryIndex = beforeHash.indexOf('?');
    const path = queryIndex >= 0 ? beforeHash.slice(0, queryIndex) : beforeHash;
    return { path, hash };
};

const decodePath = (path: string) => {
    try {
        return decodeURIComponent(path);
    } catch {
        return path;
    }
};

const normalizePath = (path: string) => {
    const parts: string[] = [];
    path.replace(/^\/+/, '').split('/').forEach((part) => {
        if (!part || part === '.') return;
        if (part === '..') {
            parts.pop();
            return;
        }
        parts.push(part);
    });
    return parts.join('/');
};

const resolveZipPath = (baseDir: string, href: string) => {
    const { path, hash } = splitHref(href);
    if (!path) return { fullPath: '', hash };

    try {
        const base = `https://epub.local/${baseDir ? `${baseDir.replace(/\/$/, '')}/` : ''}`;
        const url = new URL(path, base);
        return {
            fullPath: normalizePath(decodePath(url.pathname)),
            hash
        };
    } catch {
        const combined = path.startsWith('/') ? path : `${baseDir ? `${baseDir}/` : ''}${path}`;
        return {
            fullPath: normalizePath(decodePath(combined)),
            hash
        };
    }
};

const getZipFile = (zip: JSZip, fullPath: string) => {
    const normalized = normalizePath(fullPath);
    const exact = zip.file(normalized);
    if (exact) return exact;

    const lower = normalized.toLowerCase();
    return Object.values(zip.files).find((entry) => !entry.dir && entry.name.toLowerCase() === lower) || null;
};

const parseXml = (source: string, label: string) => {
    const doc = new DOMParser().parseFromString(source, 'application/xml');
    const parserError = doc.getElementsByTagName('parsererror')[0];
    if (parserError) {
        throw new Error(`${label} parse failed`);
    }
    return doc;
};

const elementsByLocalName = (root: ParentNode, localName: string) =>
    Array.from(root.querySelectorAll('*')).filter((el) => el.localName.toLowerCase() === localName.toLowerCase());

const firstElementByLocalName = (root: ParentNode, localName: string) =>
    elementsByLocalName(root, localName)[0] || null;

const firstTextByLocalName = (root: ParentNode, localName: string) =>
    firstElementByLocalName(root, localName)?.textContent?.trim() || '';

const getMimeType = (path: string, declaredType?: string) => {
    if (declaredType) return declaredType;
    const ext = path.split('.').pop()?.toLowerCase() || '';
    const mimeByExt: Record<string, string> = {
        css: 'text/css',
        jpg: 'image/jpeg',
        jpeg: 'image/jpeg',
        png: 'image/png',
        gif: 'image/gif',
        svg: 'image/svg+xml',
        webp: 'image/webp',
        otf: 'font/otf',
        ttf: 'font/ttf',
        woff: 'font/woff',
        woff2: 'font/woff2',
        mp3: 'audio/mpeg',
        mp4: 'video/mp4'
    };
    return mimeByExt[ext] || 'application/octet-stream';
};

const resourceToDataUri = (zip: JSZip, cache: ResourceCache, fullPath: string, mediaType?: string) => {
    const normalized = normalizePath(fullPath);
    if (!normalized) return Promise.resolve(null);

    const cached = cache.get(normalized);
    if (cached) return cached;

    const promise = (async () => {
        const file = getZipFile(zip, normalized);
        if (!file) return null;
        const base64 = await file.async('base64');
        return `data:${getMimeType(normalized, mediaType)};base64,${base64}`;
    })();

    cache.set(normalized, promise);
    return promise;
};

const rewriteCssUrls = async (css: string, baseDir: string, zip: JSZip, cache: ResourceCache) => {
    const urlRegex = /url\(\s*(['"]?)(.*?)\1\s*\)/gi;
    let rewritten = '';
    let lastIndex = 0;

    for (const match of css.matchAll(urlRegex)) {
        const rawUrl = match[2]?.trim() || '';
        rewritten += css.slice(lastIndex, match.index);
        lastIndex = (match.index || 0) + match[0].length;

        if (!rawUrl || isExternalUrl(rawUrl) || rawUrl.startsWith('data:')) {
            rewritten += match[0];
            continue;
        }

        const { fullPath } = resolveZipPath(baseDir, rawUrl);
        const dataUri = await resourceToDataUri(zip, cache, fullPath);
        rewritten += dataUri ? `url("${dataUri}")` : match[0];
    }

    rewritten += css.slice(lastIndex);
    return rewritten;
};

const parseNavToc = async (zip: JSZip, navItem: ManifestItem, opfDir: string) => {
    const file = getZipFile(zip, navItem.fullPath);
    if (!file) return [];

    const source = await file.async('text');
    const doc = new DOMParser().parseFromString(source, 'text/html');
    const navs = Array.from(doc.getElementsByTagName('nav'));
    const tocNav = navs.find((nav) => {
        const epubType = nav.getAttribute('epub:type') || nav.getAttribute('type') || '';
        return epubType.split(/\s+/).includes('toc');
    }) || navs[0];

    if (!tocNav) return [];

    return Array.from(tocNav.querySelectorAll('a[href]')).map((anchor) => {
        const href = anchor.getAttribute('href') || '';
        const resolved = resolveZipPath(opfDir, href);
        let depth = 0;
        let parent = anchor.parentElement;
        while (parent && parent !== tocNav) {
            if (parent.localName.toLowerCase() === 'ol') depth += 1;
            parent = parent.parentElement;
        }
        return {
            label: anchor.textContent?.trim() || basename(href),
            href,
            fullPath: resolved.fullPath,
            hash: resolved.hash,
            depth: Math.max(0, depth - 1),
            chapterIndex: 0
        };
    });
};

const parseNcxToc = async (zip: JSZip, ncxItem: ManifestItem, opfDir: string) => {
    const file = getZipFile(zip, ncxItem.fullPath);
    if (!file) return [];

    const source = await file.async('text');
    const doc = parseXml(source, 'NCX');
    const navPoints = elementsByLocalName(doc, 'navPoint');

    return navPoints.map((navPoint) => {
        const content = elementsByLocalName(navPoint, 'content')[0];
        const src = content?.getAttribute('src') || '';
        const resolved = resolveZipPath(opfDir, src);
        const label = firstTextByLocalName(navPoint, 'text') || basename(src);
        let depth = 0;
        let parent = navPoint.parentElement;
        while (parent) {
            if (parent.localName.toLowerCase() === 'navpoint') depth += 1;
            parent = parent.parentElement;
        }
        return {
            label,
            href: src,
            fullPath: resolved.fullPath,
            hash: resolved.hash,
            depth,
            chapterIndex: 0
        };
    });
};

const loadBook = async (zip: JSZip): Promise<EpubBook> => {
    const containerFile = getZipFile(zip, 'META-INF/container.xml');
    if (!containerFile) throw new Error('META-INF/container.xml was not found');

    const containerDoc = parseXml(await containerFile.async('text'), 'EPUB container');
    const rootFiles = elementsByLocalName(containerDoc, 'rootfile');
    const rootFile = rootFiles.find((el) => el.getAttribute('media-type') === 'application/oebps-package+xml') || rootFiles[0];
    const opfPath = rootFile?.getAttribute('full-path');
    if (!opfPath) throw new Error('EPUB package file was not found');

    const opfFile = getZipFile(zip, opfPath);
    if (!opfFile) throw new Error('EPUB package file could not be opened');

    const opfDir = dirname(opfPath);
    const opfDoc = parseXml(await opfFile.async('text'), 'EPUB package');
    const manifestEl = firstElementByLocalName(opfDoc, 'manifest');
    const spineEl = firstElementByLocalName(opfDoc, 'spine');
    if (!manifestEl || !spineEl) throw new Error('EPUB manifest or spine is missing');

    const manifestItems = elementsByLocalName(manifestEl, 'item').map((item): ManifestItem => {
        const href = item.getAttribute('href') || '';
        return {
            id: item.getAttribute('id') || '',
            href,
            fullPath: resolveZipPath(opfDir, href).fullPath,
            mediaType: item.getAttribute('media-type') || '',
            properties: item.getAttribute('properties') || ''
        };
    });

    const manifest = new Map(manifestItems.map((item) => [item.id, item]));
    const rawChapters = elementsByLocalName(spineEl, 'itemref')
        .map((itemRef) => manifest.get(itemRef.getAttribute('idref') || ''))
        .filter((item): item is ManifestItem => Boolean(item))
        .filter((item) => /x?html/i.test(item.mediaType) || /\.(?:xhtml|html?)$/i.test(item.href));

    let toc = await (async () => {
        const navItem = manifestItems.find((item) => item.properties.split(/\s+/).includes('nav'));
        if (navItem) return parseNavToc(zip, navItem, opfDir);

        const spineTocId = spineEl.getAttribute('toc') || '';
        const ncxItem = manifest.get(spineTocId) || manifestItems.find((item) => item.mediaType === 'application/x-dtbncx+xml');
        if (ncxItem) return parseNcxToc(zip, ncxItem, opfDir);

        return [];
    })();

    const chapters = rawChapters.map((item, index): Chapter => {
        const tocLabel = toc.find((tocItem) => tocItem.fullPath === item.fullPath)?.label;
        return {
            id: item.id || item.fullPath || String(index),
            href: item.href,
            fullPath: item.fullPath,
            label: tocLabel || basename(item.href) || `Chapter ${index + 1}`
        };
    });

    toc = toc.map((tocItem) => {
        const chapterIndex = chapters.findIndex((chapter) => chapter.fullPath === tocItem.fullPath);
        return {
            ...tocItem,
            chapterIndex: chapterIndex >= 0 ? chapterIndex : 0
        };
    });

    if (chapters.length === 0) throw new Error('No readable chapters were found in this EPUB');

    return {
        title: firstTextByLocalName(opfDoc, 'title'),
        creator: firstTextByLocalName(opfDoc, 'creator'),
        opfDir,
        chapters,
        toc
    };
};

const sanitizeDocument = (doc: Document) => {
    doc.querySelectorAll('script, iframe, object, embed').forEach((node) => node.remove());
    doc.querySelectorAll('*').forEach((el) => {
        Array.from(el.attributes).forEach((attr) => {
            if (/^on/i.test(attr.name) || attr.name.toLowerCase() === 'srcdoc') {
                el.removeAttribute(attr.name);
            }
        });
    });
};

const renderChapterHtml = async (
    zip: JSZip,
    cache: ResourceCache,
    chapter: Chapter
) => {
    const chapterFile = getZipFile(zip, chapter.fullPath);
    if (!chapterFile) throw new Error('Chapter file was not found');

    const source = await chapterFile.async('text');
    const doc = new DOMParser().parseFromString(source, 'text/html');
    const baseDir = dirname(chapter.fullPath);
    sanitizeDocument(doc);

    const stylesheetLinks = Array.from(doc.querySelectorAll('link[href]')).filter((link) =>
        (link.getAttribute('rel') || '').toLowerCase().split(/\s+/).includes('stylesheet')
    );

    await Promise.all(stylesheetLinks.map(async (link) => {
        const href = link.getAttribute('href') || '';
        if (!href || isExternalUrl(href)) return;

        const { fullPath } = resolveZipPath(baseDir, href);
        const cssFile = getZipFile(zip, fullPath);
        if (!cssFile) return;

        const css = await cssFile.async('text');
        const style = doc.createElement('style');
        style.textContent = await rewriteCssUrls(css, dirname(fullPath), zip, cache);
        link.replaceWith(style);
    }));

    await Promise.all(Array.from(doc.querySelectorAll('style')).map(async (style) => {
        style.textContent = await rewriteCssUrls(style.textContent || '', baseDir, zip, cache);
    }));

    await Promise.all(Array.from(doc.querySelectorAll<HTMLElement>('[style]')).map(async (el) => {
        const style = el.getAttribute('style') || '';
        el.setAttribute('style', await rewriteCssUrls(style, baseDir, zip, cache));
    }));

    await Promise.all(Array.from(doc.querySelectorAll('*')).map(async (el) => {
        const name = el.localName.toLowerCase();

        if (name === 'a') {
            const href = el.getAttribute('href') || '';
            if (!href) return;

            if (/^(?:https?:|mailto:|tel:|\/\/)/i.test(href)) {
                el.setAttribute('target', '_blank');
                el.setAttribute('rel', 'noopener noreferrer');
                return;
            }

            const resolved = resolveZipPath(baseDir, href);
            if (!resolved.fullPath || resolved.fullPath === chapter.fullPath) {
                el.setAttribute('href', resolved.hash ? `#${resolved.hash}` : '#');
                return;
            }

            el.setAttribute('href', '#');
            el.setAttribute('data-epub-target', `${resolved.fullPath}${resolved.hash ? `#${resolved.hash}` : ''}`);
            return;
        }

        const resourceAttrs = ['src', 'poster', 'href', 'xlink:href'];
        await Promise.all(resourceAttrs.map(async (attrName) => {
            const value = el.getAttribute(attrName);
            if (!value || isExternalUrl(value) || value.startsWith('data:')) return;
            if (attrName === 'href' && !['image', 'use'].includes(name)) return;

            const { fullPath } = resolveZipPath(baseDir, value);
            const dataUri = await resourceToDataUri(zip, cache, fullPath);
            if (dataUri) el.setAttribute(attrName, dataUri);
        }));
    }));

    const head = doc.head || doc.documentElement.insertBefore(doc.createElement('head'), doc.body);
    // The chapter's own page, written with PAPER's plain strings rather than
    // with the theme tokens. The frame below is sandboxed without
    // `allow-same-origin`, so it has an opaque origin and a custom property
    // declared out in the app does not resolve inside it at all: the
    // `var(--text-primary)` this block used to hand `html` was dead for exactly
    // that reason, which left the body's white propagating to the canvas and no
    // mat around the reading column. PAPER carries the light theme's values
    // token by token, so the page agrees with the `data-theme="light"` island
    // the frame element sits in.
    const readerStyle = doc.createElement('style');
    readerStyle.textContent = `
        :root { color-scheme: light; }
        html { background: ${PAPER.mat}; }
        body {
            box-sizing: border-box;
            max-width: 820px;
            min-height: 100vh;
            margin: 0 auto;
            padding: 40px 48px 64px;
            background: ${PAPER.bg};
            color: ${PAPER.ink};
            font-family: Georgia, "Times New Roman", serif;
            font-size: 18px;
            line-height: 1.75;
            overflow-wrap: break-word;
        }
        img, svg, video, canvas {
            max-width: 100%;
            height: auto;
        }
        table {
            max-width: 100%;
            border-collapse: collapse;
        }
        pre {
            white-space: pre-wrap;
        }
        a {
            color: ${PAPER.link};
        }
        /* off-scale: the book's own reading layout inside the sandboxed frame,
           not the app chrome; it has no relation to the app's breakpoints. */
        @media (max-width: 720px) {
            body {
                padding: 24px 20px 48px;
                font-size: 16px;
            }
        }
    `;
    head.prepend(readerStyle);

    const bridge = doc.createElement('script');
    bridge.textContent = `
        document.addEventListener('click', function (event) {
            var target = event.target && event.target.closest ? event.target.closest('a[data-epub-target]') : null;
            if (!target) return;
            event.preventDefault();
            parent.postMessage({ type: 'epub:navigate', href: target.getAttribute('data-epub-target') }, '*');
        });
        window.addEventListener('message', function (event) {
            if (!event.data || event.data.type !== 'epub:scroll') return;
            var id = String(event.data.hash || '');
            var escaped = window.CSS && CSS.escape ? CSS.escape(id) : id.replace(/["\\\\]/g, '\\\\$&');
            var target = document.getElementById(id) || document.querySelector('[name="' + escaped + '"]');
            if (target && target.scrollIntoView) target.scrollIntoView();
        });
    `;
    doc.body.appendChild(bridge);

    return `<!doctype html>\n${doc.documentElement.outerHTML}`;
};

const EpubPreview: React.FC<EpubPreviewProps> = ({ fileUuid, filename, shareToken, compact = false }) => {
    const { t } = useTranslation();
    const iframeRef = useRef<HTMLIFrameElement | null>(null);
    const zipRef = useRef<JSZip | null>(null);
    const resourceCacheRef = useRef<ResourceCache>(new Map());
    const [book, setBook] = useState<EpubBook | null>(null);
    const [chapterIndex, setChapterIndex] = useState(0);
    const [chapterHtml, setChapterHtml] = useState('');
    const [loading, setLoading] = useState(true);
    const [chapterLoading, setChapterLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [tocOpen, setTocOpen] = useState(!compact);
    const [pendingHash, setPendingHash] = useState<string | null>(null);

    const contentUrl = useMemo(
        () => buildContentUrl(fileUuid, shareToken),
        [fileUuid, shareToken]
    );

    useEffect(() => {
        let cancelled = false;

        const run = async () => {
            setLoading(true);
            setError(null);
            setBook(null);
            setChapterHtml('');
            setChapterIndex(0);
            resourceCacheRef.current = new Map();

            try {
                const response = await apiFetch(contentUrl);
                const zip = await JSZip.loadAsync(await response.arrayBuffer());
                const loadedBook = await loadBook(zip);
                if (cancelled) return;

                zipRef.current = zip;
                setBook(loadedBook);
            } catch (err) {
                if (!cancelled) {
                    setError(err instanceof Error ? err.message : String(err));
                    zipRef.current = null;
                }
            } finally {
                if (!cancelled) setLoading(false);
            }
        };

        run();
        return () => {
            cancelled = true;
        };
    }, [contentUrl]);

    useEffect(() => {
        let cancelled = false;
        const zip = zipRef.current;
        const chapter = book?.chapters[chapterIndex];

        if (!zip || !book || !chapter) return;

        const run = async () => {
            setChapterLoading(true);
            setError(null);

            try {
                const html = await renderChapterHtml(zip, resourceCacheRef.current, chapter);
                if (!cancelled) setChapterHtml(html);
            } catch (err) {
                if (!cancelled) setError(err instanceof Error ? err.message : String(err));
            } finally {
                if (!cancelled) setChapterLoading(false);
            }
        };

        run();
        return () => {
            cancelled = true;
        };
    }, [book, chapterIndex]);

    useEffect(() => {
        const handleMessage = (event: MessageEvent) => {
            // Only the chapter iframe may drive navigation.
            if (event.source !== iframeRef.current?.contentWindow) return;
            if (event.data?.type !== 'epub:navigate' || !book) return;
            const href = String(event.data.href || '');
            const { path, hash } = splitHref(href);
            const targetIndex = book.chapters.findIndex((chapter) => chapter.fullPath === path);
            if (targetIndex >= 0) {
                setPendingHash(hash || null);
                setChapterIndex(targetIndex);
            }
        };

        window.addEventListener('message', handleMessage);
        return () => window.removeEventListener('message', handleMessage);
    }, [book]);

    useEffect(() => {
        if (!pendingHash || !chapterHtml) return;

        const timer = window.setTimeout(() => {
            iframeRef.current?.contentWindow?.postMessage({ type: 'epub:scroll', hash: pendingHash }, '*');
            setPendingHash(null);
        }, 120);

        return () => window.clearTimeout(timer);
    }, [chapterHtml, chapterIndex, pendingHash]);

    const goToChapter = useCallback((nextIndex: number) => {
        if (!book) return;
        setChapterIndex(Math.min(Math.max(nextIndex, 0), book.chapters.length - 1));
    }, [book]);

    const activeChapter = book?.chapters[chapterIndex];
    const canGoPrev = chapterIndex > 0;
    const canGoNext = Boolean(book && chapterIndex < book.chapters.length - 1);

    if (loading) {
        return (
            <div className="status-pane status-pane--filled">
                <Loader2 className="animate-spin" size={compact ? 20 : 32} />
                {!compact && <span>{t('preview.epub.loading', 'EPUBを読み込み中...')}</span>}
            </div>
        );
    }

    if (error || !book) {
        return (
            <div className="status-pane status-pane--filled status-pane--stacked status-pane--padded status-pane--error">
                <AlertCircle size={compact ? 28 : 48} />
                <strong>{t('preview.epub.errorTitle', 'EPUBを表示できません')}</strong>
                {!compact && <p style={{ color: 'var(--text-muted)', maxWidth: '520px' }}>{error || t('preview.epub.invalid', 'このEPUBは読み込めませんでした。')}</p>}
            </div>
        );
    }

    return (
        // The chapter itself is the book's own paper - a white page with dark
        // ink - so that region is pinned to the light theme below, while
        // everything around it (the toc panel, the pager bar, the progress
        // readout) is application chrome and follows the user's theme.
        <div className="vw-shell vw-shell--row">
            {!compact && tocOpen && (
                <aside className="vw-panel vw-panel--left vw-panel--wide vw-panel--stack" style={{ minHeight: 0 }}>
                    <div style={{ padding: 'var(--space-6) var(--space-6) var(--space-5)', borderBottom: '1px solid var(--border-color)' }}>
                        <div style={{ display: 'flex', gap: 'var(--space-4)', alignItems: 'center', color: 'var(--accent-primary)', marginBottom: 'var(--space-4)' }}>
                            <BookOpen size={18} />
                            <span style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-bold)' }}>{t('preview.epub.book', 'EPUB')}</span>
                        </div>
                        <h3 style={{ margin: 0, fontSize: 'var(--text-4)', lineHeight: 'var(--leading-tight)', wordBreak: 'break-word' }}>{book.title || filename}</h3>
                        {book.creator && <p style={{ margin: 'var(--space-4) 0 0', color: 'var(--text-muted)', fontSize: 'var(--text-2)' }}>{book.creator}</p>}
                    </div>
                    <div className="vw-scroll" style={{ overflowY: 'auto', padding: 'var(--space-4)', flex: 1 }}>
                        {(book.toc.length ? book.toc : book.chapters.map((chapter, index) => ({
                            label: chapter.label,
                            href: chapter.href,
                            fullPath: chapter.fullPath,
                            hash: '',
                            depth: 0,
                            chapterIndex: index
                        }))).map((item, index) => {
                            const active = item.chapterIndex === chapterIndex;
                            return (
                                // The label is a plain child rather than a
                                // `.vw-row-name`: that one ellipsises to a single
                                // line, and a chapter title is a sentence the reader
                                // has to be able to finish, so it keeps wrapping.
                                // The left padding is the toc's nesting depth, which
                                // is why it is still written out here; the row's
                                // background is the class's, so that a hover - which
                                // this list never had - is not shadowed by an inline
                                // fill.
                                <button
                                    key={`${item.fullPath}-${item.hash}-${index}`}
                                    className={active ? 'vw-row is-active' : 'vw-row'}
                                    onClick={() => {
                                        setPendingHash(item.hash || null);
                                        goToChapter(item.chapterIndex);
                                    }}
                                    style={{
                                        padding: `9px 10px 9px ${10 + item.depth * 16}px`,
                                        marginBottom: 'var(--space-1)',
                                        fontSize: 'var(--text-3)',
                                        lineHeight: 'var(--leading-tight)'
                                    }}
                                >
                                    {item.label}
                                </button>
                            );
                        })}
                    </div>
                </aside>
            )}

            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                <div className="vw-bar" style={{ padding: compact ? '0 var(--space-4)' : '0 var(--space-6)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', minWidth: 0 }}>
                        {!compact && (
                            <button
                                onClick={() => setTocOpen((open) => !open)}
                                title={t('preview.epub.toggleToc', '目次を表示/非表示')}
                                className="ui-icon-button ui-icon-button--framed"
                            >
                                <List size={16} />
                            </button>
                        )}
                        <div style={{ minWidth: 0 }}>
                            <div className="ui-text-ellipsis" style={{ fontSize: compact ? 'var(--text-2)' : 'var(--text-3)', fontWeight: 'var(--weight-semibold)' }}>
                                {activeChapter?.label || book.title || filename}
                            </div>
                            {!compact && (
                                <div className="vw-bar-note">
                                    {t('preview.epub.chapterPosition', '{{current}} / {{total}}', { current: chapterIndex + 1, total: book.chapters.length })}
                                </div>
                            )}
                        </div>
                    </div>
                    {/* `.vw-bar-actions` carries the `margin-left: auto` the bar's
                        `space-between` used to provide. The two pagers are the app's
                        icon button, so the disabled end of the book is an opacity
                        and a cursor - nothing that would shadow the class's hover. */}
                    <div className="vw-bar-actions">
                        <button
                            onClick={() => goToChapter(chapterIndex - 1)}
                            disabled={!canGoPrev}
                            className="ui-icon-button ui-icon-button--framed"
                            style={{ cursor: canGoPrev ? 'pointer' : 'default', opacity: canGoPrev ? 1 : 0.4 }}
                            title={t('preview.epub.previous', '前の章')}
                        >
                            <ChevronLeft size={18} />
                        </button>
                        <button
                            onClick={() => goToChapter(chapterIndex + 1)}
                            disabled={!canGoNext}
                            className="ui-icon-button ui-icon-button--framed"
                            style={{ cursor: canGoNext ? 'pointer' : 'default', opacity: canGoNext ? 1 : 0.4 }}
                            title={t('preview.epub.next', '次の章')}
                        >
                            <ChevronRight size={18} />
                        </button>
                    </div>
                </div>

                {/* The reading area is a theme island rather than a second
                    hand-written palette: `data-theme="light"` makes every token
                    under it resolve to its light value, which is what the
                    hand-written greys were reaching for, and it is the same set of
                    values the sandboxed page above is built from. */}
                <div className="vw-paper" data-theme="light" style={{ position: 'relative', flex: 1, minHeight: 0 }}>
                    {chapterLoading && (
                        // A wash over the book's white page, not a scrim over the
                        // app: `--overlay-scrim` would black the page out, so this
                        // is `.vw-paper-dim` (`--paper-scrim`) under the shared
                        // "covering a pane that has already rendered" shape. The
                        // z-index orders it against the frame below and nothing
                        // else, so it stays inline.
                        <div className="status-pane status-pane--overlay vw-paper-dim" style={{ zIndex: 1 }}>
                            <Loader2 className="animate-spin" size={22} />
                            {!compact && <span>{t('preview.loadingPreview')}</span>}
                        </div>
                    )}
                    <iframe
                        ref={iframeRef}
                        key={`${activeChapter?.fullPath || ''}-${chapterIndex}`}
                        data-epub-reader="true"
                        srcDoc={chapterHtml}
                        title={`${filename} - ${activeChapter?.label || ''}`}
                        sandbox="allow-scripts allow-popups"
                        className="vw-paper-frame vw-paper-frame--fill"
                    />
                </div>
            </div>
        </div>
    );
};

export default EpubPreview;
