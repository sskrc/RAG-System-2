import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Database, FolderOpen } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { useFolderReader, type FolderReader } from '../Common/useFolderReader';
import type { Cell } from './devForensic/model';
import { openAgilent } from './folderData/agilent';
import { openKvDoc } from './folderData/kvDoc';
import { FolderDataError, type Chart, type DataDoc } from './folderData/model';
import styles from './FolderDataPreview.module.css';

// Folders that are a summary and a few tables: a LevelDB / RocksDB store (its
// keys and values) and an Agilent MassHunter `.d` run (its XML descriptions
// and, when MSScan.bin can be read, the total ion chromatogram). Each is read
// through the folder's own routes. "Open as folder" goes inside when the name
// lies (a `.d` of something else).

interface FolderDataPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    folderIno?: number;
    onOpenAsFolder?: () => void;
}

const cellText = (c: Cell): string => (c === null ? '' : String(c));

const open = (filename: string, reader: FolderReader, signal: AbortSignal): Promise<DataDoc> =>
    /\.d$/i.test(filename) ? openAgilent(reader, signal) : openKvDoc(reader, signal);

const CHART = { width: 1000, height: 200 };

const ChartView: React.FC<{ chart: Chart }> = ({ chart }) => {
    const { t } = useTranslation();
    const path = useMemo(() => {
        const n = chart.xs.length;
        if (n < 2) return '';
        const x0 = chart.xs[0]; const x1 = chart.xs[n - 1];
        const top = Math.max(...chart.ys) || 1;
        return chart.xs.map((x, i) => `${i === 0 ? 'M' : 'L'}${(((x - x0) / (x1 - x0 || 1)) * CHART.width).toFixed(1)},${(CHART.height - (chart.ys[i] / top) * (CHART.height - 4) - 2).toFixed(1)}`).join('');
    }, [chart]);
    if (!path) return null;
    const last = chart.xs[chart.xs.length - 1];
    return (
        <div className={styles.chart}>
            <svg className={styles.chartSvg} viewBox={`0 0 ${CHART.width} ${CHART.height}`} preserveAspectRatio="none" role="img" aria-label={t(`preview.folderData.chart.${chart.id}`)}>
                <line className={styles.chartAxis} x1={0} y1={CHART.height} x2={CHART.width} y2={CHART.height} />
                <path className={styles.chartLine} d={path} />
            </svg>
            <div className={styles.chartCaption}>
                <span>{t(`preview.folderData.chart.${chart.id}`)}</span>
                <span>{chart.xs[0].toFixed(2)} - {last.toFixed(2)} {chart.xUnit}</span>
            </div>
        </div>
    );
};

const FolderDataPreview: React.FC<FolderDataPreviewProps> = ({ fileUuid, filename, shareToken, folderIno, onOpenAsFolder }) => {
    const { t } = useTranslation();
    const reader = useFolderReader({ fileUuid, shareToken, listIno: folderIno, isFolder: true });
    const [state, setState] = useState<{ key: string; doc?: DataDoc; error?: string } | null>(null);
    const [tab, setTab] = useState<string | null>(null);
    const [query, setQuery] = useState('');
    const [opened, setOpened] = useState<number | null>(null);
    const key = `${fileUuid}\n${shareToken ?? ''}`;

    useEffect(() => {
        const controller = new AbortController();
        void (async () => {
            try {
                const doc = await open(filename, reader, controller.signal);
                if (!controller.signal.aborted) setState({ key, doc });
            } catch (e) {
                if (controller.signal.aborted) return;
                setState({ key, error: e instanceof FolderDataError ? e.code : (e instanceof Error ? e.message : String(e)) });
            }
        })();
        return () => controller.abort();
    }, [filename, key, reader]);

    const current = state?.key === key ? state : null;
    const doc = current?.doc;
    const sections = useMemo(() => (doc ? doc.sections.filter((s) => s.total > 0) : []), [doc]);
    const active = sections.find((s) => s.id === tab) ?? sections[0] ?? null;
    const needle = query.trim().toLowerCase();
    const rows = useMemo(
        () => (active ? active.rows.map((row, index) => ({ row, index })).filter(({ row }) => !needle || row.cells.some((c) => cellText(c).toLowerCase().includes(needle))) : []),
        [active, needle],
    );

    if (!current) return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    if (!doc) {
        return (
            <div className="status-pane status-pane--stacked status-pane--padded status-pane--error">
                <AlertCircle size={32} />
                <span>{t(`preview.folderData.err.${current.error}`, { defaultValue: current.error ?? '' })}</span>
                {onOpenAsFolder && (
                    <button type="button" className="ui-secondary-action" onClick={onOpenAsFolder}>
                        <FolderOpen size={14} />
                        {t('preview.folderData.openAsFolder')}
                    </button>
                )}
            </div>
        );
    }

    const items = sections.map((s) => ({ key: s.id, label: `${t(`preview.folderData.sec.${s.id}`)} (${s.total.toLocaleString('en-US')})` }));
    return (
        <div className="vw-shell">
            <div className="vw-bar">
                <Database size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{t(`preview.folderData.format.${doc.format}`)}</span>
                {onOpenAsFolder && (
                    <div className="vw-bar-actions">
                        <button type="button" className="ui-secondary-action" onClick={onOpenAsFolder}>
                            <FolderOpen size={14} />
                            {t('preview.folderData.openAsFolder')}
                        </button>
                    </div>
                )}
            </div>
            {doc.summary.length > 0 && (
                <div className={`vw-kv ${styles.summary}`}>
                    {doc.summary.map(([k, v], i) => (
                        <React.Fragment key={`${k}${i}`}>
                            <span className="vw-kv-key">{t(`preview.folderData.sum.${k}`)}</span>
                            <span className="vw-kv-value">{v}</span>
                        </React.Fragment>
                    ))}
                </div>
            )}
            {doc.chart && <ChartView chart={doc.chart} />}
            {doc.notes.map((n) => <div key={n} className="vw-note vw-note--ruled">{t(`preview.folderData.note.${n}`)}</div>)}
            {items.length > 1 && (
                <div className={styles.toolbar}>
                    <ViewModeTabs<string> active={active?.id ?? ''} items={items} onChange={(k) => { setTab(k); setQuery(''); setOpened(null); }} />
                </div>
            )}
            {active ? (
                <>
                    <div className={styles.toolbar}>
                        <input
                            type="search" value={query} onChange={(e) => setQuery(e.target.value)}
                            placeholder={t('preview.folderData.filterRows')} className={`vw-field ${styles.search}`}
                            aria-label={t('preview.folderData.filterRows')}
                        />
                        <span className="vw-bar-note">{t('preview.folderData.rowCount', { count: rows.length, total: active.total })}</span>
                    </div>
                    <div className={`vw-scroll ${styles.tableScroll}`}>
                        <table className="vw-table">
                            <thead>
                                <tr>{active.columns.map((c) => <th key={c.key}>{t(`preview.folderData.col.${c.key}`)}</th>)}</tr>
                            </thead>
                            <tbody>
                                {rows.map(({ row, index }) => (
                                    <React.Fragment key={index}>
                                        <tr className="ui-state-row">
                                            {row.cells.map((cell, k) => {
                                                const c = active.columns[k];
                                                const text = cellText(cell);
                                                return (
                                                    <td key={k} className={c?.num ? styles.num : c?.mono ? styles.mono : undefined}>
                                                        {k === 0 && row.detail ? (
                                                            <button type="button" className={styles.rowButton} aria-expanded={opened === index} onClick={() => setOpened(opened === index ? null : index)}>{text}</button>
                                                        ) : text}
                                                    </td>
                                                );
                                            })}
                                        </tr>
                                        {opened === index && row.detail && (
                                            <tr><td colSpan={active.columns.length}><pre className={styles.detail}>{row.detail}</pre></td></tr>
                                        )}
                                    </React.Fragment>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </>
            ) : (
                <StatusPane tone="info">{t('preview.folderData.empty')}</StatusPane>
            )}
        </div>
    );
};

export default FolderDataPreview;
