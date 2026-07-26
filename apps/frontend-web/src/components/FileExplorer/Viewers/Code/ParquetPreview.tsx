import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Loader2, Table2 } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';
import { formatSize } from '../../../../utils/fileUtils';

// Apache Parquet table preview via hyparquet (pure JS, reads column chunks
// on demand). Rows are paginated to keep large files responsive.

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
    const [buffer, setBuffer] = useState<ArrayBuffer | null>(null);

    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setError(null);
        setColumns([]);
        setRows([]);
        setTotalRows(0);
        setPage(0);
        setBuffer(null);

        (async () => {
            try {
                const res = await fetch(buildContentUrl(fileUuid, shareToken));
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const data = await res.arrayBuffer();
                if (cancelled) return;

                const { parquetMetadata, parquetSchema } = await import('hyparquet');
                const metadata = parquetMetadata(data);
                if (cancelled) return;

                const schema = parquetSchema(metadata);
                const columnNames = schema.children.map(child => child.element.name);
                setColumns(columnNames);
                setTotalRows(Number(metadata.num_rows));
                setBuffer(data);
            } catch (e) {
                if (!cancelled) {
                    setError(e instanceof Error ? e.message : String(e));
                    setLoading(false);
                }
            }
        })();

        return () => { cancelled = true; };
    }, [fileUuid, shareToken]);

    useEffect(() => {
        if (!buffer) return;
        let cancelled = false;
        setLoading(true);

        (async () => {
            try {
                const { parquetReadObjects } = await import('hyparquet');
                const rowStart = page * PAGE_SIZE;
                const objects = await parquetReadObjects({
                    file: buffer,
                    rowStart,
                    rowEnd: Math.min(rowStart + PAGE_SIZE, totalRows || rowStart + PAGE_SIZE),
                });
                if (cancelled) return;
                setRows(objects.map(obj => columns.map(col => (obj as Record<string, unknown>)[col])));
            } catch (e) {
                if (!cancelled) setError(e instanceof Error ? e.message : String(e));
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();

        return () => { cancelled = true; };
    }, [buffer, page, columns, totalRows]);

    if (error) {
        return (
            <div style={{ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '12px', color: 'var(--text-muted)', background: '#1e1e2e', padding: '24px', textAlign: 'center' }}>
                <AlertCircle size={32} />
                <span>{error}</span>
            </div>
        );
    }

    const totalPages = Math.max(1, Math.ceil(totalRows / PAGE_SIZE));

    return (
        <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', background: '#1e1e2e' }}>
            {!compact && (
                <div style={{ height: '40px', flexShrink: 0, display: 'flex', alignItems: 'center', gap: '10px', padding: '0 14px', borderBottom: '1px solid #333', background: '#252526', color: '#ccc', fontSize: '13px' }}>
                    <Table2 size={16} />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{filename}</span>
                    <span style={{ color: 'var(--text-muted)' }}>
                        {t('preview.parquet.stats', '{{rows}} 行 × {{cols}} 列', { rows: totalRows.toLocaleString(), cols: columns.length })}
                        {fileSizeBytes ? ` · ${formatSize(fileSizeBytes)}` : ''}
                    </span>
                    <div style={{ flex: 1 }} />
                    {totalPages > 1 && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <button
                                onClick={() => setPage(p => Math.max(0, p - 1))}
                                disabled={page === 0}
                                style={{ background: 'rgba(255,255,255,0.08)', border: 'none', borderRadius: '4px', color: '#ccc', cursor: page === 0 ? 'default' : 'pointer', padding: '2px 10px', opacity: page === 0 ? 0.4 : 1 }}
                            >
                                ←
                            </button>
                            <span style={{ color: 'var(--text-muted)', fontSize: '12px' }}>{page + 1} / {totalPages}</span>
                            <button
                                onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))}
                                disabled={page >= totalPages - 1}
                                style={{ background: 'rgba(255,255,255,0.08)', border: 'none', borderRadius: '4px', color: '#ccc', cursor: page >= totalPages - 1 ? 'default' : 'pointer', padding: '2px 10px', opacity: page >= totalPages - 1 ? 0.4 : 1 }}
                            >
                                →
                            </button>
                        </div>
                    )}
                </div>
            )}
            <div style={{ flex: 1, overflow: 'auto', minHeight: 0, position: 'relative' }}>
                {loading && (
                    <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '12px', color: 'var(--text-muted)', background: 'rgba(30,30,46,0.7)', zIndex: 1 }}>
                        <Loader2 size={24} className="animate-spin" />
                    </div>
                )}
                <table style={{ borderCollapse: 'collapse', minWidth: '100%', fontSize: '13px', color: '#ddd' }}>
                    <thead>
                        <tr style={{ position: 'sticky', top: 0, background: '#2d2d3a', zIndex: 1 }}>
                            <th style={{ padding: '8px 12px', textAlign: 'right', color: 'var(--text-muted)', fontWeight: 500, borderBottom: '1px solid #444' }}>#</th>
                            {columns.map(col => (
                                <th key={col} style={{ padding: '8px 12px', textAlign: 'left', fontWeight: 600, borderBottom: '1px solid #444', whiteSpace: 'nowrap' }}>{col}</th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map((row, i) => (
                            <tr key={i} style={{ background: i % 2 === 0 ? 'transparent' : 'rgba(255,255,255,0.02)' }}>
                                <td style={{ padding: '6px 12px', textAlign: 'right', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', fontSize: '12px' }}>
                                    {page * PAGE_SIZE + i + 1}
                                </td>
                                {row.map((cell, j) => (
                                    <td key={j} style={{ padding: '6px 12px', borderBottom: '1px solid rgba(255,255,255,0.04)', whiteSpace: 'nowrap', maxWidth: '400px', overflow: 'hidden', textOverflow: 'ellipsis' }}>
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
