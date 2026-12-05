import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';
import { useContentUrl } from '../Common/ShareContext';
import ViewModeTabs from '../Common/ViewModeTabs';
import type { DocInfo, DviPage, PictureItem, Section } from './docFont/model';
import { MAX_DOC_BYTES, openDocFormat } from './docFont/openDocFormat';
import styles from './DocFormatPreview.module.css';

// The document family as information: Ichitaro (JTD), TeX DVI pages, OneNote
// sections and packages, WinHelp, e-book databases (PalmDoc, eReader, LRF,
// LIT) and PML. Each parser hands over the same sections: key/value lists,
// tables, text, typeset pages and pictures.

interface DocFormatPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

type Mode = 'formatted' | 'source';

const PagesView: React.FC<{ section: Extract<Section, { kind: 'pages' }> }> = ({ section }) => {
    const { t } = useTranslation();
    const [index, setIndex] = useState(0);
    const page: DviPage | undefined = section.pages[Math.min(index, section.pages.length - 1)];
    if (!page) return null;
    return (
        <div className={styles.pages}>
            <div className={styles.pager}>
                <button type="button" className="ui-icon-button ui-icon-button--framed" aria-label={t('preview.docFont.prevPage')} title={t('preview.docFont.prevPage')} disabled={index <= 0} onClick={() => setIndex(index - 1)}>
                    <ChevronLeft size={16} />
                </button>
                <span>{index + 1} / {section.pages.length}</span>
                <button type="button" className="ui-icon-button ui-icon-button--framed" aria-label={t('preview.docFont.nextPage')} title={t('preview.docFont.nextPage')} disabled={index >= section.pages.length - 1} onClick={() => setIndex(index + 1)}>
                    <ChevronRight size={16} />
                </button>
            </div>
            <svg className={`vw-card ${styles.sheet}`} viewBox={`0 0 ${section.width} ${section.height}`} role="img" aria-label={t('preview.docFont.pageLabel', { n: index + 1 })}>
                <g transform="translate(96 96)">
                    {page.rules.map((r, i) => <rect key={`r${i}`} className={styles.ink} x={r.x} y={r.y} width={r.w} height={r.h} />)}
                    {page.runs.map((run, i) => <text key={i} className={styles.glyphs} x={run.xs.join(' ')} y={run.y} fontSize={run.size}>{run.text}</text>)}
                </g>
            </svg>
        </div>
    );
};

const PicturesView: React.FC<{ section: Extract<Section, { kind: 'pictures' }>; urls: Map<PictureItem, string> }> = ({ section, urls }) => {
    const { t } = useTranslation();
    return (
        <div className={styles.pictures}>
            {section.items.map((p, i) => (
                <figure key={i} className={`vw-card ${styles.picture}`}>
                    <img src={urls.get(p)} alt={t('preview.docFont.pictureAlt', { n: i + 1 })} className={styles.image} />
                    <figcaption className={styles.caption}>{p.label}</figcaption>
                </figure>
            ))}
        </div>
    );
};

const SectionView: React.FC<{ section: Section; urls: Map<PictureItem, string> }> = ({ section, urls }) => {
    const { t } = useTranslation();
    const tr = (key: string) => t(`preview.docFont.${key}`, { defaultValue: key });
    return (
        <section className={styles.section}>
            <h3 className={styles.sectionTitle}>{tr(section.title)}</h3>
            {section.kind === 'kv' && (
                <div className="vw-kv">
                    {section.rows.map(([k, v], i) => (
                        <React.Fragment key={i}>
                            <span className="vw-kv-key">{tr(k)}</span>
                            <span className="vw-kv-value">{v}</span>
                        </React.Fragment>
                    ))}
                </div>
            )}
            {section.kind === 'table' && (
                <div className={styles.tableWrap}>
                    <table className="vw-table">
                        <thead><tr>{section.columns.map((c, i) => <th key={i}>{tr(c)}</th>)}</tr></thead>
                        <tbody>
                            {section.rows.map((row, i) => (
                                <tr key={i}>{section.columns.map((_, j) => <td key={j} className={styles.cell}>{row[j] ?? ''}</td>)}</tr>
                            ))}
                        </tbody>
                    </table>
                    {section.rows.length === 0 && <div className="vw-note">{t('preview.docFont.empty')}</div>}
                </div>
            )}
            {section.kind === 'text' && <pre className={`vw-code ${styles.text}`}>{section.text}</pre>}
            {section.kind === 'pages' && <PagesView section={section} />}
            {section.kind === 'pictures' && <PicturesView section={section} urls={urls} />}
        </section>
    );
};

const DocFormatPreview: React.FC<DocFormatPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const [loaded, setLoaded] = useState<{ info: DocInfo; urls: Map<PictureItem, string> } | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [mode, setMode] = useState<Mode>('formatted');

    useEffect(() => {
        const controller = new AbortController();
        setLoaded(null);
        setError(null);
        const made: string[] = [];
        void (async () => {
            try {
                const res = await apiFetch(contentUrl, { signal: controller.signal });
                if (Number(res.headers.get('content-length') ?? 0) > MAX_DOC_BYTES) throw new Error(t('preview.docFont.tooLarge'));
                const bytes = new Uint8Array(await res.arrayBuffer());
                if (bytes.length > MAX_DOC_BYTES) throw new Error(t('preview.docFont.tooLarge'));
                const result = openDocFormat(bytes, filename);
                // The pictures a file carries are shown through object URLs that live as long as the result does.
                const urls = new Map<PictureItem, string>();
                for (const section of result.sections) {
                    if (section.kind !== 'pictures') continue;
                    for (const p of section.items) {
                        const url = URL.createObjectURL(new Blob([p.bytes as BlobPart], { type: p.mime }));
                        made.push(url);
                        urls.set(p, url);
                    }
                }
                if (!controller.signal.aborted) setLoaded({ info: result, urls });
            } catch (e) {
                if (!controller.signal.aborted) setError(e instanceof Error ? e.message : String(e));
            }
        })();
        return () => {
            controller.abort();
            made.forEach((u) => URL.revokeObjectURL(u));
        };
    }, [contentUrl, filename, t]);

    const tabs = useMemo(
        () => [
            { key: 'formatted' as const, label: t('preview.docFont.formatted') },
            { key: 'source' as const, label: t('preview.docFont.source') },
        ],
        [t],
    );

    if (error) return <StatusPane tone="error">{error}</StatusPane>;
    if (!loaded) return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;

    const { info, urls } = loaded;
    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{info.format}</span>
                {info.raw !== undefined && <ViewModeTabs active={mode} items={tabs} onChange={setMode} />}
            </div>
            <div className={`vw-scroll ${styles.pane}`}>
                {info.notes.map((n, i) => <div key={i} className="vw-note">{t(`preview.docFont.${n}`, { defaultValue: n })}</div>)}
                {mode === 'source' && info.raw !== undefined ? (
                    <pre className={`vw-code ${styles.text}`}>{info.raw}</pre>
                ) : (
                    info.sections.map((s, i) => <SectionView key={i} section={s} urls={urls} />)
                )}
            </div>
        </div>
    );
};

export default DocFormatPreview;
