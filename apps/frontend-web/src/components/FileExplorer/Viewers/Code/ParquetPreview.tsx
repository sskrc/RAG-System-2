import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Table2 } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';
import { formatSize } from '../../../../utils/fileUtils';
import StatusPane from '../../../common/StatusPane';
import type { ParquetSource } from './parquetSource';

// Apache Parquet table preview via hyparquet (pure JS). The file is read by
// Range requests (parquetSource.ts): the footer, then the column chunks of the
// rows on the current page. Rows are paginated to keep large files responsive.

interface ParquetPreviewProps {
    fileUuid: string;
    filename: string;
    fileSizeBytes?: number;
    shareToken?: string;
    shareSubPath?: string;
    compact?: boolean;
}

const PAGE_SIZE = 100;

const formatCell = (value: unknown): string => {
    if (value === null || value === undefined) return '';
    if (value instanceof Date) return value.toISOString();
    if (typeof value === 'bigint') return value.toString();
    if (typeof value === 'object') {
        if (value instanceof Uint8Array) return `<${value.length} bytes>`;
        try { return JSON.stringify(value); } catch { return String(value); }
    }
    return String(value);
};

const ParquetPreview: React.FC<ParquetPreviewProps> = ({ fileUuid, filename, fileSizeBytes, shareToken, compact = false }) => {
    const { t } = useTranslation();
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [columns, setColumns] = useState<string[]>([]);
    const [rows, setRows] = useState<unknown[][]>([]);
    const [totalRows, setTotalRows] = useState(0);
    const [page, setPage] = useState(0);
    const [source, setSource] = useState<ParquetSource | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        setLoading(true);
        setError(null);
        setColumns([]);
        setRows([]);
        setTotalRows(0);
        setPage(0);
        setSource(null);

        (async () => {
            try {
                const { openParquet } = await import('./parquetSource');
                const opened = await openParquet(buildContentUrl(fileUuid, shareToken), { signal: controller.signal });
                if (controller.signal.aborted) return;
                setColumns(opened.columns);
                setTotalRows(opened.totalRows);
                setSource(opened);
            } catch (e) {
                if (!controller.signal.aborted) {
                    setError(e instanceof Error ? e.message : String(e));
                    setLoading(false);
                }
            }
        })();

        // Also stops the Range reads of a page still loading.
        return () => controller.abort();
    }, [fileUuid, shareToken]);

    useEffect(() => {
        if (!source) return;
        let cancelled = false;
        setLoading(true);

        (async () => {
            try {
                const { readParquetRows } = await import('./parquetSource');
                const rowStart = page * PAGE_SIZE;
                const pageRows = await readParquetRows(
                    source,
                    rowStart,
                    Math.min(rowStart + PAGE_SIZE, source.totalRows || rowStart + PAGE_SIZE),
                );
                if (cancelled) return;
                setRows(pageRows);
            } catch (e) {
                if (!cancelled) setError(e instanceof Error ? e.message : String(e));
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();

        return () => { cancelled = true; };
    }, [source, page]);

    if (error) {
        return (
            <StatusPane tone="error">{error}</StatusPane>
        );
    }

    const totalPages = Math.max(1, Math.ceil(totalRows / PAGE_SIZE));

    return (
        <div className="vw-shell">
            {!compact && (
                <div className="vw-bar">
                    <Table2 size={16} />
                    <span className="vw-bar-title">{filename}</span>
                    <span className="vw-bar-note">
                        {t('preview.parquet.stats', '{{rows}} 行 × {{cols}} 列', { rows: totalRows.toLocaleString(), cols: columns.length })}
                        {fileSizeBytes ? ` · ${formatSize(fileSizeBytes)}` : ''}
                    </span>
                    {totalPages > 1 && (
                        /* `.vw-bar-actions` carries the `margin-left: auto` that the
                           spacer <div> used to provide, so the group is the last
                           child rather than a flex filler plus a group. */
                        <div className="vw-bar-actions">
                            <button
                                className="ui-icon-button"
                                onClick={() => setPage(p => Math.max(0, p - 1))}
                                disabled={page === 0}
                                style={{ cursor: page === 0 ? 'default' : 'pointer', opacity: page === 0 ? 0.4 : 1 }}
                            >
                                ←
                            </button>
                            <span className="vw-bar-note">{page + 1} / {totalPages}</span>
                            <button
                                className="ui-icon-button"
                                onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))}
                                disabled={page >= totalPages - 1}
                                style={{ cursor: page >= totalPages - 1 ? 'default' : 'pointer', opacity: page >= totalPages - 1 ? 0.4 : 1 }}
                            >
                                →
                            </button>
                        </div>
                    )}
                </div>
            )}
            <div className="vw-scroll" style={{ flex: 1, overflow: 'auto', minHeight: 0, position: 'relative' }}>
                {loading && <StatusPane tone="loading" overlay />}
                {/* `.vw-table` brings the sticky head, the zebra and the cell
                    rules, so the only thing left per cell is what is specific to
                    this grid: the right-aligned row-number column and the cap on
                    how wide one value may grow. */}
                <table className="vw-table vw-table--numeric" style={{ minWidth: '100%' }}>
                    <thead>
                        <tr>
                            <th style={{ textAlign: 'right' }}>#</th>
                            {columns.map(col => (
                                <th key={col}>{col}</th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map((row, i) => (
                            <tr key={i}>
                                <td style={{ textAlign: 'right', color: 'var(--text-muted)' }}>
                                    {page * PAGE_SIZE + i + 1}
                                </td>
                                {row.map((cell, j) => (
                                    <td key={j} className="ui-text-ellipsis" style={{ maxWidth: '400px' }}>
                                        {formatCell(cell)}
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

export default ParquetPreview;
