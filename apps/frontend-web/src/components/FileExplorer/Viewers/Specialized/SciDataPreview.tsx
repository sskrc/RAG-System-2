import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Info, Sigma } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { fetchHead } from '../../../../lib/rangeBuffer';
import ViewModeTabs from '../Common/ViewModeTabs';
import { useContentUrl } from '../Common/ShareContext';
import GraphvizPreview from '../Code/GraphvizPreview';
import { SCI_LIMITS, SciError, type SciContent, type SciDoc, type SciFormat, type SciTable, type SciView } from './sciData/model';
import { parseSci } from './sciData/parse';
import styles from './SciDataPreview.module.css';

// Science data: SBML / CellML / SED-ML / OMEX (systems biology), VOTable
// (astronomy), HepMC / LHE / SLHA (particle physics). The parsers in
// sciData/ return views of tables and a Graphviz graph; this shows them.

interface SciDataPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

interface Loaded { key: string; doc: SciDoc | null; error: string | null }

const FORMAT_LABEL: Record<SciFormat, string> = {
    sbml: 'SBML', cellml: 'CellML', sedml: 'SED-ML', omex: 'OMEX', votable: 'VOTable', hepmc: 'HepMC', lhe: 'LHE', slha: 'SLHA',
};

/** Views listed as tabs up to this many; more become a dropdown. */
const TAB_CAP = 7;
const LIST_CAP = 1000;

type Sub = 'table' | 'graph';

function Table({ table, t }: { table: SciTable; t: (k: string, o?: Record<string, unknown>) => string }) {
    const text = (s: string) => (s.startsWith('@') ? t(`preview.sciData.col_${s.slice(1)}`) : s);
    return (
        <div className={styles.tableBlock}>
            {table.title && <div className="vw-section">{text(table.title)}</div>}
            <table className={`vw-table ${styles.table}`}>
                <thead>
                    <tr>{table.head.map((h, i) => <th key={i}>{text(h)}</th>)}</tr>
                </thead>
                <tbody>
                    {table.rows.map((r, i) => (
                        <tr key={i}>{r.map((c, j) => <td key={j} className={styles.cell}>{c}</td>)}</tr>
                    ))}
                </tbody>
            </table>
            {table.total > table.rows.length && (
                <div className="vw-note">{t('preview.sciData.rowsOf', { shown: table.rows.length.toLocaleString(), total: table.total.toLocaleString() })}</div>
            )}
        </div>
    );
}

function Content({ content, t }: { content: SciContent; t: (k: string, o?: Record<string, unknown>) => string }) {
    const [sub, setSub] = useState<Sub>(content.dot && content.tables.length === 0 ? 'graph' : 'table');
    const both = !!content.dot && content.tables.length > 0;
    const shown: Sub = content.dot && (!both || sub === 'graph') ? 'graph' : 'table';
    return (
        <div className={styles.content}>
            {both && (
                <div className={styles.subTabs}>
                    <ViewModeTabs
                        active={shown}
                        onChange={setSub}
                        items={[{ key: 'table', label: t('preview.sciData.sub_table') }, { key: 'graph', label: t('preview.sciData.sub_graph') }]}
                    />
                </div>
            )}
            {shown === 'graph' && content.dot ? (
                <div className={styles.graph}><GraphvizPreview value={content.dot} /></div>
            ) : (
                <div className={`vw-scroll ${styles.tables}`}>
                    {content.tables.map((tb, i) => <Table key={i} table={tb} t={t} />)}
                    {content.note && <div className="vw-note">{t(`preview.sciData.note_${content.note.key}`, content.note.values)}</div>}
                    {content.tables.length === 0 && !content.note && <div className="vw-note">{t('preview.sciData.empty')}</div>}
                </div>
            )}
        </div>
    );
}

const SciDataPreview: React.FC<SciDataPreviewProps> = ({ fileUuid, filename, shareToken, shareParentUuid }) => {
    const { t } = useTranslation();
    const contentUrl = useContentUrl(fileUuid, { shareToken, shareParentUuid });
    const key = `${contentUrl}\u0000${filename}`;
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    const [viewKey, setViewKey] = useState('');
    const [itemIdx, setItemIdx] = useState(0);
    const [showInfo, setShowInfo] = useState(false);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        (async () => {
            try {
                const head = await fetchHead(contentUrl, SCI_LIMITS.maxBytes, { signal });
                if (signal.aborted) return;
                const doc = await parseSci(head.bytes, filename, head.truncated);
                if (signal.aborted) return;
                setLoaded({ key, doc, error: null });
                setViewKey('');
                setItemIdx(0);
            } catch (e) {
                if (!signal.aborted) setLoaded({ key, doc: null, error: e instanceof SciError ? e.message : e instanceof Error ? e.message : String(e) });
            }
        })();
        return () => controller.abort();
    }, [contentUrl, filename, key]);

    const current = loaded?.key === key ? loaded : null;
    if (!current) return <StatusPane tone="loading">{t('preview.sciData.loading')}</StatusPane>;
    const doc = current.doc;
    if (current.error || !doc) {
        return <StatusPane tone="error">{current.error === 'tooLarge' ? t('preview.sciData.tooLarge') : t('preview.sciData.badFormat', { detail: current.error ?? '' })}</StatusPane>;
    }

    const view: SciView = doc.views.find(v => v.key === viewKey) ?? doc.views[0];
    const viewLabel = (v: SciView) => `${v.prefix ? `${v.prefix}: ` : ''}${v.literal ? v.label : t(`preview.sciData.view_${v.label}`)}`;
    const item = view.items ? view.items[Math.min(itemIdx, view.items.length - 1)] : null;
    const content: SciContent | undefined = view.content ?? item?.build();
    const selectView = (k: string) => { setViewKey(k); setItemIdx(0); };

    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <Sigma size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">
                    {FORMAT_LABEL[doc.format]}{doc.title ? ` · ${doc.title}` : ''}
                    {doc.truncated ? ` · ${t('preview.sciData.truncated')}` : ''}
                </span>
                <div className="vw-bar-actions">
                    {doc.views.length > 1 && doc.views.length <= TAB_CAP && (
                        <ViewModeTabs active={view.key} onChange={selectView} items={doc.views.map(v => ({ key: v.key, label: viewLabel(v) }))} />
                    )}
                    {doc.views.length > TAB_CAP && (
                        <select className="vw-field" value={view.key} onChange={e => selectView(e.target.value)} aria-label={t('preview.sciData.view')}>
                            {doc.views.map(v => <option key={v.key} value={v.key}>{viewLabel(v)}</option>)}
                        </select>
                    )}
                    {doc.meta.length > 0 && (
                        <button type="button" className="ui-icon-button" aria-pressed={showInfo} aria-label={t('preview.sciData.info')} title={t('preview.sciData.info')} onClick={() => setShowInfo(v => !v)}>
                            <Info size={16} />
                        </button>
                    )}
                </div>
            </div>
            {showInfo && (
                <div className={styles.info}>
                    <div className="vw-kv">
                        {doc.meta.map(([k, v, literal], i) => (
                            <React.Fragment key={`${k}-${i}`}>
                                <span className="vw-kv-key">{literal ? k : t(`preview.sciData.meta_${k}`, { defaultValue: k })}</span>
                                <span className="vw-kv-value">{v}</span>
                            </React.Fragment>
                        ))}
                    </div>
                </div>
            )}
            <div className={styles.body}>
                {view.items && (
                    <div className={`vw-scroll ${styles.list}`}>
                        <div className="vw-section">{t(`preview.sciData.view_${view.label}`)}<span className={styles.count}>{view.items.length.toLocaleString()}</span></div>
                        {view.items.slice(0, LIST_CAP).map((it, i) => (
                            <button key={i} type="button" className={`vw-row${i === itemIdx ? ' is-active' : ''}`} aria-pressed={i === itemIdx} onClick={() => setItemIdx(i)}>
                                <span className="vw-row-name">{it.label}</span>
                            </button>
                        ))}
                        {view.items.length > LIST_CAP && <div className="vw-note">{t('preview.sciData.moreRows', { count: view.items.length - LIST_CAP })}</div>}
                    </div>
                )}
                {content && <Content key={`${view.key}-${itemIdx}`} content={content} t={t as (k: string, o?: Record<string, unknown>) => string} />}
            </div>
        </div>
    );
};

export default SciDataPreview;
