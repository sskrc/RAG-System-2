import React, { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronRight, SearchCode } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { useContentUrl } from '../Common/ShareContext';
import type { Cell, Doc, Row, Section } from './devForensic/model';
import { MAX_FORENSIC_BYTES, openForensic } from './devForensic/open';
import { useForensic } from './devForensic/useForensic';
import styles from './DevForensicPreview.module.css';

// Developer and forensic files read as a summary plus tables: crash dumps, PDB,
// linker maps, class and dex files, journals and logs, Prefetch, registry hives,
// the MFT and USN journal, EWF images. A row with a detail opens to it.

interface DevForensicPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const RAW = 'raw';
const cellText = (c: Cell): string => (c === null ? '' : String(c));

const DevForensicPreview: React.FC<DevForensicPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const state = useForensic(contentUrl, MAX_FORENSIC_BYTES, useCallback((bytes: Uint8Array, truncated: boolean) => openForensic(bytes, filename, truncated), [filename]));
    const [tab, setTab] = useState<string | null>(null);
    const [query, setQuery] = useState('');
    const [opened, setOpened] = useState<Set<Row>>(new Set());

    const doc: Doc | null = state.status === 'ready' ? state.value : null;
    const sections = useMemo(() => (doc ? doc.sections.filter(s => s.total > 0) : []), [doc]);
    const active: string | null = tab !== null && (tab === RAW ? !!doc?.raw : sections.some(s => s.id === tab)) ? tab : sections[0]?.id ?? (doc?.raw ? RAW : null);
    const section: Section | null = sections.find(s => s.id === active) ?? null;
    const needle = query.trim().toLowerCase();
    const rows = useMemo(
        () => (section ? (needle ? section.rows.filter(r => r.cells.some(c => cellText(c).toLowerCase().includes(needle)) || (r.detail ?? '').toLowerCase().includes(needle)) : section.rows) : []),
        [section, needle],
    );

    if (state.status === 'loading') return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    if (state.status === 'error') return <StatusPane tone="error">{t(`preview.devForensic.err.${state.code}`, { defaultValue: state.detail ?? state.code })}</StatusPane>;
    if (!doc) return null;

    const hasDetail = !!section?.rows.some(r => r.detail);
    const toggle = (row: Row) => setOpened(prev => { const n = new Set(prev); if (n.has(row)) n.delete(row); else n.add(row); return n; });
    const items = [
        ...sections.map(s => ({ key: s.id, label: `${t(`preview.devForensic.sec.${s.id}`)} (${s.total.toLocaleString('en-US')})` })),
        ...(doc.raw ? [{ key: RAW, label: t('preview.devForensic.tabSource') }] : []),
    ];

    return (
        <div className="vw-shell">
            <div className="vw-bar">
                <SearchCode size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{t(`preview.devForensic.format.${doc.format}`)}</span>
            </div>
            {doc.summary.length > 0 && (
                <div className={`vw-kv ${styles.summary}`}>
                    {doc.summary.map(([k, v], i) => (
                        <React.Fragment key={`${k}${i}`}>
                            <span className="vw-kv-key">{t(`preview.devForensic.sum.${k}`)}</span>
                            <span className="vw-kv-value">{v}</span>
                        </React.Fragment>
                    ))}
                </div>
            )}
            {doc.notes.map(n => <div key={n} className="vw-note vw-note--ruled">{t(`preview.devForensic.note.${n}`)}</div>)}
            {items.length > 1 && (
                <div className={styles.toolbar}>
                    <ViewModeTabs<string> active={active ?? ''} items={items} onChange={k => { setTab(k); setQuery(''); }} />
                </div>
            )}
            {active === RAW ? (
                <pre className={`vw-code ${styles.raw}`}>{doc.raw}</pre>
            ) : section ? (
                <>
                    <div className={styles.toolbar}>
                        <input
                            type="search" value={query} onChange={e => setQuery(e.target.value)}
                            placeholder={t('preview.devForensic.filterRows')} className={`vw-field ${styles.search}`}
                            aria-label={t('preview.devForensic.filterRows')}
                        />
                        <span className="vw-bar-note">{t('preview.devForensic.rowCount', { count: rows.length, total: section.total })}</span>
                    </div>
                    <div className={`vw-scroll ${styles.tableScroll}`}>
                        <table className="vw-table">
                            <thead>
                                <tr>
                                    {hasDetail && <th />}
                                    {section.columns.map(c => <th key={c.key}>{t(`preview.devForensic.col.${c.key}`)}</th>)}
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map((row, i) => {
                                    const isOpen = opened.has(row);
                                    return (
                                        <React.Fragment key={i}>
                                            <tr className="ui-state-row">
                                                {hasDetail && (
                                                    <td>
                                                        {row.detail && (
                                                            <button type="button" className="ui-plain-button" aria-expanded={isOpen} onClick={() => toggle(row)} aria-label={t('preview.devForensic.toggleDetail')} title={t('preview.devForensic.toggleDetail')}>
                                                                {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                                                            </button>
                                                        )}
                                                    </td>
                                                )}
                                                {row.cells.map((cell, k) => {
                                                    const c = section.columns[k];
                                                    return <td key={k} className={c?.num ? styles.num : c?.mono ? styles.mono : undefined}>{cellText(cell)}</td>;
                                                })}
                                            </tr>
                                            {isOpen && row.detail && (
                                                <tr>
                                                    <td colSpan={section.columns.length + 1} className={styles.detailCell}>
                                                        <pre className={`vw-code ${styles.detailText}`}>{row.detail}</pre>
                                                    </td>
                                                </tr>
                                            )}
                                        </React.Fragment>
                                    );
                                })}
                            </tbody>
                        </table>
                        {section.total > section.rows.length && <div className="vw-note">{t('preview.devForensic.rowsShown', { shown: section.rows.length.toLocaleString('en-US'), total: section.total.toLocaleString('en-US') })}</div>}
                    </div>
                </>
            ) : (
                <StatusPane tone="info">{t('preview.devForensic.empty')}</StatusPane>
            )}
        </div>
    );
};

export default DevForensicPreview;
