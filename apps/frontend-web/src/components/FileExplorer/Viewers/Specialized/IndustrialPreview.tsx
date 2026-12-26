import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Factory } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { useContentUrl } from '../Common/ShareContext';
import IndustrialScene from './IndustrialScene';
import { openIndustrial } from './industrial/open';
import { IndustrialError, type IndustrialDoc, type Table } from './industrial/types';
import styles from './IndustrialPreview.module.css';

// Files of the plant and the lab bench that this viewer reads for what they say, not for how they
// play: Altium schematics and boards, PLC ladders, Simulink diagrams, robot programs, ROS bags,
// Modelica and XTCE. Each is parsed to diagrams, tables and a few facts (industrial/types.ts).

interface IndustrialPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

type Tab = 'diagram' | 'tables' | 'info' | 'source';

/** Characters of the source shown. */
const MAX_TEXT_CHARS = 400_000;

type Loaded = { key: string; doc?: IndustrialDoc; truncated?: boolean; error?: { code: string; detail?: string } };

const TableView: React.FC<{ table: Table }> = ({ table }) => {
    const { t } = useTranslation();
    return (
        <div className={`vw-scroll ${styles.scroll}`}>
            <table className="vw-table">
                <thead>
                    <tr>{table.columns.map(c => <th key={c}>{t(`preview.industrial.col.${c}`, { defaultValue: c })}</th>)}</tr>
                </thead>
                <tbody>
                    {table.rows.map((row, i) => (
                        <tr key={i}>{row.map((cell, j) => <td key={j} className={styles.cell}>{cell}</td>)}</tr>
                    ))}
                </tbody>
            </table>
            {table.total > table.rows.length && <div className={styles.more}>{t('preview.industrial.moreRows', { shown: table.rows.length, total: table.total })}</div>}
        </div>
    );
};

const IndustrialPreview: React.FC<IndustrialPreviewProps> = ({ fileUuid, filename, shareToken, shareParentUuid }) => {
    const { t } = useTranslation();
    const contentUrl = useContentUrl(fileUuid, { shareToken, shareParentUuid });
    const loadKey = `${contentUrl}|${filename}`;
    const [result, setResult] = useState<Loaded | null>(null);
    const current = result?.key === loadKey ? result : null;
    const doc = current?.doc ?? null;
    const error = current?.error ?? null;
    const [tab, setTab] = useState<Tab | null>(null);
    const [tableIndex, setTableIndex] = useState(0);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        (async () => {
            try {
                const opened = await openIndustrial(contentUrl, filename, signal);
                if (!signal.aborted) setResult({ key: loadKey, doc: opened.doc, truncated: opened.truncated });
            } catch (e) {
                if (signal.aborted) return;
                const err = e instanceof IndustrialError
                    ? { code: e.code, detail: e.message }
                    : { code: 'OTHER', detail: e instanceof Error ? e.message : String(e) };
                setResult({ key: loadKey, error: err });
            }
        })();
        return () => controller.abort();
    }, [loadKey, contentUrl, filename]);

    const tabItems = useMemo(() => {
        if (!doc) return [];
        const items: { key: Tab; label: string }[] = [];
        if (doc.scenes.length) items.push({ key: 'diagram', label: t('preview.industrial.tab.diagram') });
        if (doc.tables.length) items.push({ key: 'tables', label: t('preview.industrial.tab.tables') });
        items.push({ key: 'info', label: t('preview.industrial.tab.info') });
        if (doc.text) items.push({ key: 'source', label: t('preview.industrial.tab.source') });
        return items;
    }, [doc, t]);
    const active: Tab = tab && tabItems.some(i => i.key === tab) ? tab : (tabItems[0]?.key ?? 'info');
    const table = doc ? doc.tables[Math.min(tableIndex, doc.tables.length - 1)] : undefined;
    const errorText = error ? `${t(`preview.industrial.error.${error.code}`, { defaultValue: t('preview.industrial.error.OTHER') })}${error.detail && error.detail !== error.code ? ` (${error.detail})` : ''}` : '';

    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <Factory size={15} />
                <span className="vw-bar-title">{filename}</span>
                {doc && <span className="vw-bar-note ui-text-ellipsis">{doc.format}</span>}
                {doc && tabItems.length > 1 && (
                    <div className="vw-bar-tabs">
                        <ViewModeTabs active={active} items={tabItems} onChange={setTab} />
                    </div>
                )}
            </div>
            {!doc && (
                <div className={styles.statusArea}>
                    {!error && <StatusPane tone="loading" overlay>{t('preview.industrial.loading')}</StatusPane>}
                    {error && <StatusPane tone="error" overlay>{errorText}</StatusPane>}
                </div>
            )}
            {doc && current?.truncated && <div className="vw-note vw-note--ruled">{t('preview.industrial.headOnly')}</div>}
            {doc && active === 'diagram' && <IndustrialScene key={loadKey} scenes={doc.scenes} notes={doc.notes.filter(n => n === 'sceneCut')} />}
            {doc && active === 'tables' && table && (
                <div className={styles.body}>
                    {doc.tables.length > 1 && (
                        <div className={styles.tableNav}>
                            <ViewModeTabs
                                active={String(Math.min(tableIndex, doc.tables.length - 1))}
                                items={doc.tables.map((tb, i) => ({ key: String(i), label: `${t(`preview.industrial.table.${tb.title}`, { defaultValue: tb.title })} (${tb.total})` }))}
                                onChange={k => setTableIndex(Number(k))}
                            />
                        </div>
                    )}
                    <TableView key={table.title} table={table} />
                </div>
            )}
            {doc && active === 'info' && (
                <div className={`vw-scroll ${styles.scroll}`}>
                    <table className="vw-table">
                        <tbody>
                            {doc.info.map(([k, v], i) => (
                                <tr key={i}>
                                    <th className={styles.infoLabel}>{t(`preview.industrial.info.${k}`, { defaultValue: k })}</th>
                                    <td className={`${styles.cell} ${styles.infoValue}`}>{v}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    {doc.notes.filter(n => n !== 'sceneCut').map(n => <div key={n} className={styles.notes}>{t(`preview.industrial.note.${n}`, { defaultValue: n })}</div>)}
                </div>
            )}
            {doc && active === 'source' && doc.text && (
                <pre className={styles.source}>{doc.text.length > MAX_TEXT_CHARS ? doc.text.slice(0, MAX_TEXT_CHARS) : doc.text}</pre>
            )}
        </div>
    );
};

export default IndustrialPreview;
