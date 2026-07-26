import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle } from 'lucide-react';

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
            <div style={{ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '12px', color: 'var(--text-muted)', background: '#1e1e2e' }}>
                <AlertCircle size={28} />
                <span>{t('preview.jsonl.noRecords', 'JSON レコードが見つかりませんでした')}</span>
            </div>
        );
    }

    return (
        <div style={{ height: '100%', overflow: 'auto', background: '#1e1e2e', color: '#ddd' }}>
            {(totalLines > MAX_ROWS || invalidLines > 0) && (
                <div style={{ padding: '8px 14px', fontSize: '12px', color: 'var(--text-muted)', borderBottom: '1px solid rgba(255,255,255,0.08)' }}>
                    {totalLines > MAX_ROWS && t('preview.jsonl.truncated', '先頭 {{max}} 行のみ表示 (全 {{total}} 行)', { max: MAX_ROWS, total: totalLines })}
                    {invalidLines > 0 && ` · ${t('preview.jsonl.invalidLines', '{{count}} 行をパースできませんでした', { count: invalidLines })}`}
                </div>
            )}
            <table style={{ borderCollapse: 'collapse', minWidth: '100%', fontSize: '13px' }}>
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
                            <td style={{ padding: '6px 12px', textAlign: 'right', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', fontSize: '12px' }}>{i + 1}</td>
                            {columns.map(col => (
                                <td key={col} style={{ padding: '6px 12px', borderBottom: '1px solid rgba(255,255,255,0.04)', whiteSpace: 'nowrap', maxWidth: '400px', overflow: 'hidden', textOverflow: 'ellipsis' }}>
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
