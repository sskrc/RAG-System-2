import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Table } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import ViewModeTabs from '../Common/ViewModeTabs';
import { useContentUrl } from '../Common/ShareContext';
import { useParsedHead } from '../Common/useFileLoad';
import { cellKey, colName, evaluate, formatValue, parseSc } from './scSheet/parse';
import styles from './ScSheetPreview.module.css';

// A Unix `sc` spreadsheet (.sc): the grid with formulas worked out where that is easy, the formulas as
// a list, and the command file as written.

interface ScSheetPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const MAX_BYTES = 16 * 1024 * 1024;
const MAX_ROWS = 500;
const MAX_COLS = 80;

type Mode = 'grid' | 'formulas' | 'source';

const parse = (bytes: Uint8Array) => parseSc(new TextDecoder('utf-8').decode(bytes));

const ALIGN = { left: styles.left, right: styles.right, center: styles.center };

const ScSheetPreview: React.FC<ScSheetPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const url = useContentUrl(fileUuid, { shareToken });
    const state = useParsedHead(url, MAX_BYTES, parse);
    const [mode, setMode] = useState<Mode>('grid');
    const sheet = state.status === 'ready' ? state.value : null;
    const values = useMemo(() => (sheet ? evaluate(sheet) : null), [sheet]);

    if (state.status === 'loading') return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    if (state.status === 'error') return <StatusPane tone="error">{t(`preview.smallFormats.sc.err.${state.code}`, { defaultValue: state.detail ?? state.code })}</StatusPane>;
    if (!sheet || !values) return null;

    const cols = Math.min(sheet.maxCol + 1, MAX_COLS);
    const rows = Math.min(sheet.maxRow + 1, MAX_ROWS);
    const formulas = [...sheet.cells.values()].filter(c => c.kind === 'formula').sort((a, b) => a.col - b.col || a.row - b.row);
    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <Table size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{t('preview.smallFormats.sc.summary', { cells: sheet.cells.size, formulas: formulas.length })}</span>
                <div className="vw-bar-actions">
                    <ViewModeTabs
                        active={mode}
                        onChange={setMode}
                        items={[
                            { key: 'grid', label: t('preview.smallFormats.sc.tabs.grid') },
                            { key: 'formulas', label: t('preview.smallFormats.sc.tabs.formulas') },
                            { key: 'source', label: t('preview.smallFormats.source') },
                        ]}
                    />
                </div>
            </div>
            {state.truncated && <div className="vw-note vw-note--ruled">{t('preview.smallFormats.truncated')}</div>}
            {mode === 'grid' && (
                <div className="vw-scroll">
                    <table className={`vw-table vw-table--grid`}>
                        <thead>
                            <tr>
                                <th />
                                {Array.from({ length: cols }, (_, c) => <th key={c} className={styles.cell}>{colName(c)}</th>)}
                            </tr>
                        </thead>
                        <tbody>
                            {Array.from({ length: rows }, (_, r) => (
                                <tr key={r}>
                                    <th className={`${styles.cell} ${styles.rowHead}`}>{r}</th>
                                    {Array.from({ length: cols }, (_, c) => {
                                        const cell = sheet.cells.get(cellKey(c, r));
                                        if (!cell) return <td key={c} className={styles.cell} />;
                                        const v = values.get(cellKey(c, r)) ?? null;
                                        const precision = sheet.formats.get(c)?.[1];
                                        const shown = cell.kind === 'formula' && v === null ? cell.expr : formatValue(v, cell.kind === 'text' ? undefined : precision);
                                        return (
                                            <td key={c} className={`${styles.cell} ${ALIGN[cell.align]} ${cell.kind === 'formula' ? styles.formula : ''} ${cell.kind === 'formula' && v === null ? styles.unsolved : ''}`} title={cell.kind === 'formula' ? `= ${cell.expr}` : undefined}>
                                                {shown}
                                            </td>
                                        );
                                    })}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    {(sheet.maxRow >= MAX_ROWS || sheet.maxCol >= MAX_COLS) && <div className="vw-note">{t('preview.smallFormats.sc.capped', { rows: MAX_ROWS, cols: MAX_COLS })}</div>}
                </div>
            )}
            {mode === 'formulas' && (
                <div className="vw-scroll">
                    <table className="vw-table">
                        <thead><tr><th>{t('preview.smallFormats.sc.col.cell')}</th><th>{t('preview.smallFormats.sc.col.formula')}</th><th>{t('preview.smallFormats.sc.col.value')}</th></tr></thead>
                        <tbody>
                            {formulas.slice(0, 5000).map(c => (
                                <tr key={cellKey(c.col, c.row)}>
                                    <td className={styles.mono}>{colName(c.col)}{c.row}</td>
                                    <td className={styles.mono}>{c.expr}</td>
                                    <td className={styles.mono}>{formatValue(values.get(cellKey(c.col, c.row)) ?? null, undefined) || '—'}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    {sheet.names.length > 0 && (
                        <div className="vw-kv">
                            {sheet.names.map(([n, r]) => <React.Fragment key={n}><span className="vw-kv-key">{n}</span><span className="vw-kv-value">{r}</span></React.Fragment>)}
                        </div>
                    )}
                </div>
            )}
            {mode === 'source' && <pre className={`vw-code ${styles.source}`}>{sheet.raw}</pre>}
        </div>
    );
};

export default ScSheetPreview;
