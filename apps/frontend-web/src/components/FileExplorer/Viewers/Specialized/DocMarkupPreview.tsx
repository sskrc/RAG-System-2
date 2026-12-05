import React, { useCallback, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronsDownUp, ChevronsUpDown, FileText } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import ViewModeTabs from '../Common/ViewModeTabs';
import { errorMessage, useParsedFile } from './hobbyData/useParsedFile';
import DocBlocks from './DocBlocks';
import { inlineText } from './docMarkup/types';
import { parseDocument, type ParsedDoc } from './docMarkup/parse';
import styles from './DocMarkupPreview.module.css';

// Text markup and document formats (reStructuredText, Org, wiki markups, man,
// Texinfo, DocBook, Evernote, AbiWord, HWPX): the document formatted, with a
// table of contents beside it and the source as written on a second tab.

interface DocMarkupPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

type Tab = 'formatted' | 'source';

const RAW_LIMIT = 400_000;

const DocMarkupPreview: React.FC<DocMarkupPreviewProps> = (props) => {
    const { t } = useTranslation();
    const state = useParsedFile<ParsedDoc>(props, parseDocument);
    const [tab, setTab] = useState<Tab>('formatted');
    const [collapsed, setCollapsed] = useState<ReadonlySet<number>>(new Set());
    const scrollRef = useRef<HTMLDivElement | null>(null);
    const parsed = state.status === 'ready' ? state.data : null;

    const toc = useMemo(
        () => (parsed ? parsed.doc.blocks.flatMap((b, i) => (b.k === 'heading' ? [{ index: i, level: b.level, label: inlineText(b.c) || '…' }] : [])) : []),
        [parsed],
    );
    const minLevel = toc.reduce((m, h) => Math.min(m, h.level), 6);

    const toggle = useCallback((index: number) => {
        setCollapsed((prev) => {
            const next = new Set(prev);
            if (next.has(index)) next.delete(index);
            else next.add(index);
            return next;
        });
    }, []);

    const jump = useCallback((index: number) => {
        if (!parsed) return;
        // Open the folded sections that hide this heading, then scroll.
        const blocks = parsed.doc.blocks;
        setCollapsed((prev) => {
            if (prev.size === 0) return prev;
            const next = new Set(prev);
            let need = (blocks[index] as { level: number }).level;
            for (let i = index - 1; i >= 0; i--) {
                const b = blocks[i];
                if (b.k === 'heading' && b.level < need) {
                    next.delete(i);
                    need = b.level;
                }
            }
            return next;
        });
        requestAnimationFrame(() => scrollRef.current?.querySelector(`[data-block="${index}"]`)?.scrollIntoView({ block: 'start' }));
    }, [parsed]);

    if (state.status === 'error') return <StatusPane tone="error">{errorMessage(t, state.code, state.message)}</StatusPane>;
    if (!parsed) return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;

    const foldable = Boolean(parsed.doc.foldable) && toc.length > 0;
    const raw = parsed.raw;
    const rawCut = raw !== null && raw.length > RAW_LIMIT;
    const showToc = tab === 'formatted' && toc.length > 1;

    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <FileText size={16} />
                <span className="vw-bar-title">{props.filename}</span>
                <span className="vw-bar-note">{t('preview.docMarkup.sections', { n: toc.length })}</span>
                <div className="vw-bar-actions">
                    {foldable && tab === 'formatted' && (
                        <>
                            <button
                                type="button"
                                className="ui-icon-button"
                                onClick={() => setCollapsed(new Set(toc.map((h) => h.index)))}
                                aria-label={t('preview.docMarkup.collapseAll')}
                                title={t('preview.docMarkup.collapseAll')}
                            >
                                <ChevronsDownUp size={16} />
                            </button>
                            <button
                                type="button"
                                className="ui-icon-button"
                                onClick={() => setCollapsed(new Set())}
                                aria-label={t('preview.docMarkup.expandAll')}
                                title={t('preview.docMarkup.expandAll')}
                            >
                                <ChevronsUpDown size={16} />
                            </button>
                        </>
                    )}
                    {raw !== null && (
                        <ViewModeTabs
                            active={tab}
                            onChange={setTab}
                            items={[
                                { key: 'formatted', label: t('preview.docMarkup.formatted') },
                                { key: 'source', label: t('preview.docMarkup.source') },
                            ]}
                        />
                    )}
                </div>
            </div>
            <div className={styles.body}>
                {showToc && (
                    <nav className={`vw-scroll ${styles.toc}`} aria-label={t('preview.docMarkup.contents')}>
                        {toc.map((h) => (
                            <button
                                type="button"
                                key={h.index}
                                className="vw-row"
                                style={{ paddingLeft: `calc(var(--space-4) + ${Math.max(0, h.level - minLevel)} * var(--space-5))` }}
                                onClick={() => jump(h.index)}
                            >
                                <span className="vw-row-name">{h.label}</span>
                            </button>
                        ))}
                    </nav>
                )}
                <div className={`vw-scroll ${styles.main}`} ref={scrollRef}>
                    {tab === 'source' && raw !== null ? (
                        <>
                            {rawCut && <div className={styles.note}>{t('preview.docMarkup.sourceCut', { n: RAW_LIMIT.toLocaleString() })}</div>}
                            <pre className={`vw-code ${styles.source}`}>{rawCut ? raw.slice(0, RAW_LIMIT) : raw}</pre>
                        </>
                    ) : parsed.doc.blocks.length === 0 ? (
                        <div className={styles.note}>{t('preview.docMarkup.empty')}</div>
                    ) : (
                        <DocBlocks blocks={parsed.doc.blocks} anchors collapsed={foldable ? collapsed : undefined} onToggle={foldable ? toggle : undefined} />
                    )}
                </div>
            </div>
        </div>
    );
};

export default DocMarkupPreview;
