import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Info, Table2 } from 'lucide-react';
import { apiFetch, apiFetchOptional } from '../../../../lib/api';
import { formatSize } from '../../../../utils/fileUtils';
import StatusPane from '../../../common/StatusPane';
import ViewModeTabs from '../Common/ViewModeTabs';
import { useFileUrls } from '../Common/ShareContext';
import type { DataCell, DataColumn, DataTable } from './dataTable/model';
import type { DataTableFormat } from './dataTable';
import styles from './DataTablePreview.module.css';

// One preview for the table formats (Avro, dBase, SPSS, SAS, Stata, ARFF,
// delimited text): the parsers in dataTable/ return a common table model, this
// shows it like the Parquet preview does. Column headers carry the type and the
// variable label; value labels can be shown instead of the stored codes.

interface DataTablePreviewProps {
    fileUuid: string;
    filename: string;
    fileSizeBytes?: number;
    shareToken?: string;
    shareParentUuid?: string;
}

const PAGE_SIZE = 200;
const MAX_FILE_BYTES = 256 * 1024 * 1024;

type Loaded = { bytes: Uint8Array; memo: Uint8Array | null; format: DataTableFormat };

const pad = (n: number) => String(n).padStart(2, '0');

function dateText(d: Date, kind: DataColumn['kind']): string {
    if (Number.isNaN(d.getTime())) return '';
    const iso = d.toISOString();
    // Years outside 0000-9999 come with a sign and extra digits; leave them as they are.
    if (kind === 'date') return iso.slice(0, iso.indexOf('T'));
    return `${iso.slice(0, iso.indexOf('T'))} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

function plain(cell: DataCell, kind: DataColumn['kind']): string {
    if (cell === null || cell === undefined) return '';
    if (cell instanceof Date) return dateText(cell, kind ?? 'datetime');
    if (typeof cell === 'bigint') return cell.toString();
    if (typeof cell === 'boolean') return cell ? 'true' : 'false';
    if (cell instanceof Uint8Array) return `<${cell.length} bytes>`;
    if (typeof cell === 'object') {
        try { return JSON.stringify(cell, (_k, v) => (typeof v === 'bigint' ? v.toString() : v instanceof Uint8Array ? `<${v.length} bytes>` : v)); } catch { return String(cell); }
    }
    return String(cell);
}

const DataTablePreview: React.FC<DataTablePreviewProps> = ({ fileUuid, filename, fileSizeBytes, shareToken, shareParentUuid }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken, shareParentUuid });
    const contentUrl = urls.contentUrl(fileUuid);
    const detached = urls.isDetached(fileUuid);
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    const [table, setTable] = useState<DataTable | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [page, setPage] = useState(0);
    const [labels, setLabels] = useState<'labels' | 'values'>('labels');
    const [header, setHeader] = useState(true);
    const [showInfo, setShowInfo] = useState(false);

    const errorText = (e: unknown): string => {
        const code = (e as { code?: string })?.code;
        if (code && (e as Error).name === 'DataFormatError') {
            const detail = (e as Error).message.includes(': ') ? (e as Error).message.split(': ').slice(1).join(': ') : '';
            return t(`preview.dataTable.errors.${code}`, { detail, size: '', defaultValue: t('preview.dataTable.errors.generic', { code }) });
        }
        return e instanceof Error ? e.message : String(e);
    };

    // Read the bytes (and a dBase table's memo file, when it has one beside it).
    useEffect(() => {
        const controller = new AbortController();
        setLoaded(null);
        setTable(null);
        setError(null);
        setPage(0);
        (async () => {
            try {
                const mod = await import('./dataTable');
                const format = mod.dataTableFormatOf(filename);
                if (!format) throw new Error(t('preview.dataTable.errors.unsupported'));
                if (fileSizeBytes && fileSizeBytes > MAX_FILE_BYTES) throw new Error(t('preview.dataTable.errors.tooLarge', { size: formatSize(fileSizeBytes) }));
                const res = await apiFetch(contentUrl, { signal: controller.signal });
                const bytes = new Uint8Array(await res.arrayBuffer());
                if (bytes.length > MAX_FILE_BYTES) throw new Error(t('preview.dataTable.errors.tooLarge', { size: formatSize(bytes.length) }));
                let memo: Uint8Array | null = null;
                if (format === 'dbf' && !detached) {
                    for (const name of mod.memoNameCandidates(filename)) {
                        const m = await apiFetchOptional(urls.relativeAssetUrl(fileUuid, name), { signal: controller.signal });
                        if (m) { memo = new Uint8Array(await m.arrayBuffer()); break; }
                    }
                }
                if (!controller.signal.aborted) setLoaded({ bytes, memo, format });
            } catch (e) {
                if (!controller.signal.aborted) setError(errorText(e));
            }
        })();
        return () => controller.abort();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [contentUrl, filename]);

    // Parse; again when the header-row switch of a delimited file changes.
    useEffect(() => {
        if (!loaded) return;
        let cancelled = false;
        (async () => {
            try {
                const mod = await import('./dataTable');
                const result = mod.parseDataTable(loaded.format, loaded.bytes, { maxRows: mod.MAX_ROWS, memo: loaded.memo, filename, header });
                if (!cancelled) { setTable(result); setPage(0); }
            } catch (e) {
                if (!cancelled) setError(errorText(e));
            }
        })();
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [loaded, header]);

    const delimited = loaded?.format === 'tsv' || loaded?.format === 'psv' || loaded?.format === 'ssv' || loaded?.format === 'fwf';
    const hasLabels = useMemo(() => !!table?.columns.some(c => c.valueLabels && c.valueLabels.size > 0), [table]);
    const hasVarLabels = useMemo(() => !!table?.columns.some(c => c.label), [table]);

    if (error) return <StatusPane tone="error">{error}</StatusPane>;
    if (!table) return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;

    const totalRows = table.totalRows ?? table.rows.length;
    const totalPages = Math.max(1, Math.ceil(table.rows.length / PAGE_SIZE));
    const shown = table.rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
    const useLabels = labels === 'labels';

    const renderCell = (cell: DataCell, col: DataColumn) => {
        const raw = plain(cell, col.kind);
        if (useLabels && col.valueLabels && cell !== null && cell !== undefined) {
            const key = typeof cell === 'string' ? cell.trim() : cell;
            const text = typeof key === 'number' || typeof key === 'string' ? col.valueLabels.get(key) : undefined;
            if (text !== undefined) return <span className={styles.labelled} title={raw}>{text}</span>;
        }
        return raw;
    };

    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <Table2 size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">
                    {t('preview.dataTable.stats', { rows: totalRows.toLocaleString(), cols: table.columns.length })}
                    {table.truncated && table.rows.length > 0 ? ` · ${t('preview.dataTable.firstRows', { n: table.rows.length.toLocaleString() })}` : ''}
                    {fileSizeBytes ? ` · ${formatSize(fileSizeBytes)}` : ''}
                </span>
                <div className="vw-bar-actions">
                    {hasLabels && (
                        <ViewModeTabs
                            active={labels}
                            onChange={setLabels}
                            items={[
                                { key: 'labels', label: t('preview.dataTable.valueLabels') },
                                { key: 'values', label: t('preview.dataTable.rawValues') },
                            ]}
                        />
                    )}
                    {delimited && (
                        <button
                            type="button"
                            className={`ui-icon-button ${styles.toggle}`}
                            aria-pressed={header}
                            aria-label={t('preview.dataTable.headerRow')}
                            title={t('preview.dataTable.headerRow')}
                            onClick={() => setHeader(h => !h)}
                        >
                            {t('preview.dataTable.headerRowShort')}
                        </button>
                    )}
                    <button
                        type="button"
                        className="ui-icon-button"
                        aria-pressed={showInfo}
                        aria-label={t('preview.dataTable.info')}
                        title={t('preview.dataTable.info')}
                        onClick={() => setShowInfo(v => !v)}
                    >
                        <Info size={16} />
                    </button>
                    {totalPages > 1 && (
                        <>
                            <button
                                type="button"
                                className={`ui-icon-button ${page === 0 ? styles.pageButtonDisabled : styles.pageButtonEnabled}`}
                                onClick={() => setPage(p => Math.max(0, p - 1))}
                                disabled={page === 0}
                                aria-label={t('preview.dataTable.prevPage')}
                                title={t('preview.dataTable.prevPage')}
                            >
                                ←
                            </button>
                            <span className="vw-bar-note">{page + 1} / {totalPages}</span>
                            <button
                                type="button"
                                className={`ui-icon-button ${page >= totalPages - 1 ? styles.pageButtonDisabled : styles.pageButtonEnabled}`}
                                onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))}
                                disabled={page >= totalPages - 1}
                                aria-label={t('preview.dataTable.nextPage')}
                                title={t('preview.dataTable.nextPage')}
                            >
                                →
                            </button>
                        </>
                    )}
                </div>
            </div>
            {showInfo && (
                <div className={styles.info}>
                    <div className="vw-kv">
                        {table.meta.map(([key, value]) => (
                            <React.Fragment key={key}>
                                <span className="vw-kv-key">{t(`preview.dataTable.meta.${key}`, { defaultValue: key })}</span>
                                <span className="vw-kv-value">{value}</span>
                            </React.Fragment>
                        ))}
                    </div>
                </div>
            )}
            {table.warnings.length > 0 && (
                <div className={styles.info}>
                    {table.warnings.map(w => <div key={w} className={styles.warning}>{t(`preview.dataTable.warn.${w}`, { defaultValue: w })}</div>)}
                </div>
            )}
            <div className={`vw-scroll ${styles.tableScroll}`}>
                <table className={`vw-table vw-table--numeric ${styles.dataTable}`}>
                    <thead>
                        <tr>
                            <th className={styles.rowNumberHeader}>#</th>
                            {table.columns.map((col, i) => (
                                <th key={i} title={col.label ? `${col.name}: ${col.label}` : col.name}>
                                    <span className={styles.headName}>{col.name}</span>
                                    <span className={styles.headType}>{col.type}</span>
                                    {hasVarLabels && col.label && <span className={styles.headLabel}>{col.label}</span>}
                                </th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {shown.map((row, i) => (
                            <tr key={i}>
                                <td className={styles.rowNumberCell}>{page * PAGE_SIZE + i + 1}</td>
                                {table.columns.map((col, j) => (
                                    <td key={j} className={`ui-text-ellipsis ${styles.valueCell}${typeof row[j] === 'number' ? ` ${styles.numberCell}` : ''}`}>
                                        {renderCell(row[j], col)}
                                    </td>
                                ))}
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </div>
    );
};

export default DataTablePreview;
