import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BookOpen, ChevronDown, ChevronRight, FileText } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { NARROW_BREAKPOINT, useElementWidth } from '../Common/useElementWidth';
import { useFileUrls } from '../Common/ShareContext';
import { ChmArchive, ChmError } from './chm/chmFile';
import { preparePage, resolveRef } from './chm/page';
import { decodePage, parseToc, type TocNode } from './chm/text';
import { TooLargeError, loadBytes } from './sciDoc/load';
import './ChmPreview.skin.css';
import styles from './ChmPreview.module.css';

// CHM help files (Microsoft Compiled HTML Help): the table of contents (.hhc) on the left, the page on the right.
// The container and its LZX compression are read here (chm/chmFile.ts, chm/lzx.ts); a page's HTML is cleaned with
// DOMPurify and loads nothing from the network (chm/page.ts).

interface ChmPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

const MAX_CHM_BYTES = 128 * 1024 * 1024;

type Loaded =
    | { key: string; ok: true; archive: ChmArchive; toc: TocNode[]; first: string | null }
    | { key: string; ok: false; code: 'tooLarge' | 'format' | 'unsupported' };

interface Target { path: string; fragment: string }

const isPage = (name: string) => /\.html?$/i.test(name);

/** The table of contents from the archive's `.hhc`, or a flat list of its pages. */
function buildToc(archive: ChmArchive): { toc: TocNode[]; first: string | null } {
    const hhc = archive.entries.find((e) => e.name.startsWith('/') && /\.hhc$/i.test(e.name));
    let toc: TocNode[] = [];
    if (hhc) {
        try { toc = parseToc(decodePage(archive.read(hhc), archive.lcid)); } catch { toc = []; }
    }
    if (toc.length === 0) {
        toc = archive.entries
            .filter((e) => e.name.startsWith('/') && isPage(e.name))
            .sort((a, b) => a.name.localeCompare(b.name))
            .slice(0, 5000)
            .map((e) => ({ title: e.name.slice(1), local: e.name, children: [] }));
    }
    const firstOf = (nodes: TocNode[]): string | null => {
        for (const n of nodes) {
            const found = n.local ?? firstOf(n.children);
            if (found) return found;
        }
        return null;
    };
    // The table's links are relative to the archive's root, as the pick of a row resolves them: the first page opens by the same path.
    const local = firstOf(toc);
    return { toc, first: local ? resolveRef('/', local).path : null };
}

const TocRows: React.FC<{
    nodes: TocNode[];
    depth: number;
    base: string;
    open: ReadonlySet<string>;
    current: string;
    onPick: (node: TocNode, id: string) => void;
    idPrefix: string;
}> = ({ nodes, depth, base, open, current, onPick, idPrefix }) => (
    <>
        {nodes.map((node, i) => {
            const id = `${idPrefix}/${i}`;
            const isOpen = open.has(id);
            const target = node.local ? resolveRef(base, node.local).path : null;
            return (
                <React.Fragment key={id}>
                    <button
                        type="button"
                        className={`vw-row ${styles.node}`}
                        aria-pressed={target !== null && target === current}
                        aria-expanded={node.children.length ? isOpen : undefined}
                        style={{ paddingLeft: `calc(var(--space-3) + ${depth} * var(--space-5))` }}
                        onClick={() => onPick(node, id)}
                        title={node.title}
                    >
                        <span className={styles.chevron}>
                            {node.children.length ? (isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />) : null}
                        </span>
                        <FileText size={14} />
                        <span className={`ui-text-ellipsis ${styles.nodeTitle}`}>{node.title || node.local}</span>
                    </button>
                    {isOpen && node.children.length > 0 && (
                        <TocRows nodes={node.children} depth={depth + 1} base={base} open={open} current={current} onPick={onPick} idPrefix={id} />
                    )}
                </React.Fragment>
            );
        })}
    </>
);

const ChmPreview: React.FC<ChmPreviewProps> = ({ fileUuid, filename, shareToken, shareParentUuid }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken, shareParentUuid });
    const contentUrl = urls.contentUrl(fileUuid);
    const key = `${contentUrl}|${filename}`;
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    const [target, setTarget] = useState<{ key: string; value: Target } | null>(null);
    const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
    const [pageError, setPageError] = useState<{ path: string; code: string } | null>(null);
    const shell = useRef<HTMLDivElement>(null);
    const holder = useRef<HTMLDivElement>(null);
    const width = useElementWidth(shell);
    const narrow = width > 0 && width < NARROW_BREAKPOINT;

    useEffect(() => {
        const controller = new AbortController();
        (async () => {
            try {
                const bytes = await loadBytes(contentUrl, MAX_CHM_BYTES, controller.signal);
                const archive = new ChmArchive(bytes);
                const { toc, first } = buildToc(archive);
                if (!controller.signal.aborted) setLoaded({ key, ok: true, archive, toc, first });
            } catch (e) {
                if (controller.signal.aborted) return;
                const code = e instanceof TooLargeError || (e instanceof ChmError && e.code === 'large') ? 'tooLarge' : e instanceof ChmError && e.code === 'unsupported' ? 'unsupported' : 'format';
                setLoaded({ key, ok: false, code });
            }
        })();
        return () => controller.abort();
    }, [contentUrl, key]);

    const current = loaded?.key === key ? loaded : null;
    const archive = current?.ok ? current.archive : null;
    const first = current?.ok ? current.first : null;
    const picked = target?.key === key ? target.value : null;
    const shown = picked ?? (first ? { path: first, fragment: '' } : null);
    const shownPath = shown?.path ?? null;
    const shownFragment = shown?.fragment ?? '';
    const fileOpened = useMemo(() => (archive && shownPath ? archive.find(shownPath) : undefined), [archive, shownPath]);

    useEffect(() => {
        const node = holder.current;
        if (!archive || !shownPath || !node) return;
        let urlsMade: string[] = [];
        try {
            const entry = archive.find(shownPath);
            if (!entry) throw new ChmError('format', 'missing');
            const prepared = preparePage(decodePage(archive.read(entry), archive.lcid), shownPath, archive);
            urlsMade = prepared.urls;
            node.replaceChildren(prepared.fragment);
            setPageError(null);
            if (shownFragment) {
                const el = Array.from(node.querySelectorAll('[id],a[name]')).find((x) => x.id === shownFragment || x.getAttribute('name') === shownFragment);
                el?.scrollIntoView();
            } else node.parentElement?.scrollTo({ top: 0 });
        } catch (e) {
            node.replaceChildren();
            setPageError({ path: shownPath, code: e instanceof ChmError ? e.code : 'format' });
        }
        return () => { for (const u of urlsMade) URL.revokeObjectURL(u); };
    }, [archive, shownPath, shownFragment]);

    // The page's own links are real anchors (keyboard and middle-click work); this only keeps the click inside the viewer.
    useEffect(() => {
        const node = holder.current;
        if (!archive || !node) return;
        const onClick = (event: MouseEvent) => {
            const a = (event.target as Element).closest('a');
            if (!a) return;
            const chm = a.getAttribute('data-chm');
            const fragment = a.getAttribute('data-chm-fragment');
            if (chm) {
                event.preventDefault();
                const hash = chm.indexOf('#');
                setTarget({ key, value: { path: hash >= 0 ? chm.slice(0, hash) : chm, fragment: hash >= 0 ? chm.slice(hash + 1) : '' } });
            } else if (fragment !== null) {
                event.preventDefault();
                const el = Array.from(node.querySelectorAll('[id],a[name]')).find((x) => x.id === fragment || x.getAttribute('name') === fragment);
                el?.scrollIntoView();
            }
        };
        node.addEventListener('click', onClick);
        return () => node.removeEventListener('click', onClick);
    }, [archive, key]);

    if (!current) return <StatusPane tone="loading">{t('preview.sciDoc.reading')}</StatusPane>;
    if (!current.ok) return <StatusPane tone="error">{t(`preview.sciDoc.chm.${current.code}`, { mb: MAX_CHM_BYTES / 1048576 })}</StatusPane>;

    const select = (path: string, fragment = '') => setTarget({ key, value: { path, fragment } });
    const pick = (node: TocNode, id: string) => {
        if (node.children.length) {
            setOpen((prev) => {
                const next = new Set(prev);
                if (next.has(id)) next.delete(id); else next.add(id);
                return next;
            });
        }
        if (node.local) {
            const { path, fragment } = resolveRef('/', node.local);
            select(path, fragment);
        }
    };
    return (
        <div ref={shell} className="vw-shell">
            <div className="vw-bar">
                <BookOpen size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{t('preview.sciDoc.chm.files', { n: current.archive.entries.filter((e) => e.name.startsWith('/') && !e.name.endsWith('/')).length.toLocaleString() })}</span>
            </div>
            <div className={`${styles.body} ${narrow ? styles.bodyNarrow : ''}`}>
                <div className={`vw-panel vw-panel--left vw-panel--wide ${styles.toc} ${narrow ? styles.tocNarrow : ''}`}>
                    <TocRows nodes={current.toc} depth={0} base="/" open={open} current={shownPath ?? ''} onPick={pick} idPrefix="" />
                </div>
                <div className={styles.stage}>
                    {pageError && <div className="vw-note">{t(`preview.sciDoc.chm.page.${pageError.code === 'unsupported' || pageError.code === 'large' ? pageError.code : 'format'}`, { path: pageError.path })}</div>}
                    {!shownPath && <div className={styles.empty}>{t('preview.sciDoc.chm.empty')}</div>}
                    {shownPath && !fileOpened && <div className="vw-note">{t('preview.sciDoc.chm.page.missing', { path: shownPath })}</div>}
                    <div ref={holder} className={`chm-page ${styles.page}`} data-theme="light" hidden={!fileOpened || pageError !== null} />
                </div>
            </div>
        </div>
    );
};

export default ChmPreview;
