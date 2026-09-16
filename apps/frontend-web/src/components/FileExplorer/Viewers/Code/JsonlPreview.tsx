import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';

// Table preview for JSON Lines (.jsonl / .ndjson): one JSON object per line.

interface JsonlPreviewProps {
    value: string;
}

const MAX_ROWS = 500;

const formatCell = (value: unknown): string => {
    if (value === null || value === undefined) return '';
    if (typeof value === 'object') {
        try { return JSON.stringify(value); } catch { return String(value); }
    }
    return String(value);
};

const JsonlPreview: React.FC<JsonlPreviewProps> = ({ value }) => {
    const { t } = useTranslation();

    const { columns, rows, totalLines, invalidLines } = useMemo(() => {
        const lines = value.split('\n').map(l => l.trim()).filter(l => l !== '');
        const parsed: Record<string, unknown>[] = [];
        let invalid = 0;
        for (const line of lines.slice(0, MAX_ROWS)) {
            try {
                const obj = JSON.parse(line);
                parsed.push(typeof obj === 'object' && obj !== null && !Array.isArray(obj) ? obj : { value: obj });
            } catch {
                invalid++;
            }
        }
        const columnSet = new Set<string>();
        parsed.forEach(obj => Object.keys(obj).forEach(key => columnSet.add(key)));
        return {
            columns: Array.from(columnSet),
            rows: parsed,
            totalLines: lines.length,
            invalidLines: invalid,
        };
    }, [value]);

    if (rows.length === 0) {
        return (
            <StatusPane tone="info" stacked padded icon={<AlertCircle size={28} />}>{t('preview.jsonl.noRecords', 'JSON レコードが見つかりませんでした')}</StatusPane>
        );
    }

    return (
        /* This viewer scrolls at its outermost element, which is also the one
           that owns the ground, so it can take neither `.vw-shell` (which
           hides overflow) nor `.vw-scroll`: pairing the scroll skin with an
           inline `background` is what `styleConventions.test.ts` reads as an
           inline value shadowing the thumb's `:hover`. The ground and the base
           ink are the same two tokens `.vw-shell` would have supplied. */
        <div style={{ height: '100%', overflow: 'auto', background: 'var(--viewer-canvas)', color: 'var(--text-primary)' }}>
            {/* The viewer apologising for its own limits, not the file speaking,
                so this is `.vw-note` rather than anything in the syntax family. */}
            {(totalLines > MAX_ROWS || invalidLines > 0) && (
                <div className="vw-note vw-note--ruled">
                    {totalLines > MAX_ROWS && t('preview.jsonl.truncated', '先頭 {{max}} 行のみ表示 (全 {{total}} 行)', { max: MAX_ROWS, total: totalLines })}
                    {invalidLines > 0 && ` · ${t('preview.jsonl.invalidLines', '{{count}} 行をパースできませんでした', { count: invalidLines })}`}
                </div>
            )}
            {/* Same grid as the parquet viewer: `.vw-table` owns the sticky
                head, the zebra and the cell padding, and only the row-number
                column and the per-value width cap stay here. */}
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
                            <td style={{ textAlign: 'right', color: 'var(--text-muted)' }}>{i + 1}</td>
                            {columns.map(col => (
                                <td key={col} className="ui-text-ellipsis" style={{ maxWidth: '400px' }}>
                                    {formatCell(row[col])}
                                </td>
                            ))}
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
};

export default JsonlPreview;
