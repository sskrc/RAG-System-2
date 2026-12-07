import React from 'react';
import { useTranslation } from 'react-i18next';
import styles from './DataGrid.module.css';

interface DataGridProps {
    columns: string[];
    rowCount: number;
    cell: (row: number, column: number) => string;
    /** Number the rows from `first` (1 by default); `null` leaves the numbers out. */
    first?: number | null;
}

const MAX_ROWS = 500;
const MAX_COLUMNS = 80;

/** A table that draws only the first rows and columns of what it is given, and says how many there are. */
const DataGrid: React.FC<DataGridProps> = ({ columns, rowCount, cell, first = 1 }) => {
    const { t } = useTranslation();
    const rows = Math.min(rowCount, MAX_ROWS);
    const cols = Math.min(columns.length, MAX_COLUMNS);
    return (
        <div className={`vw-scroll ${styles.root}`}>
            <table className="vw-table vw-table--grid">
                <thead>
                    <tr>
                        {first !== null && <th aria-label={t('preview.dataModel.row')} />}
                        {columns.slice(0, cols).map((c, i) => <th key={i}>{c}</th>)}
                    </tr>
                </thead>
                <tbody>
                    {Array.from({ length: rows }, (_, r) => (
                        <tr key={r}>
                            {first !== null && <td className={styles.index}>{first + r}</td>}
                            {Array.from({ length: cols }, (_, c) => {
                                const v = cell(r, c);
                                return <td key={c} className={`ui-text-ellipsis ${styles.cell}`} title={v}>{v}</td>;
                            })}
                        </tr>
                    ))}
                </tbody>
            </table>
            {(rowCount > rows || columns.length > cols) && (
                <div className={styles.more}>
                    {t('preview.dataModel.shown', { rows: rows.toLocaleString(), total: rowCount.toLocaleString(), columns: cols, allColumns: columns.length })}
                </div>
            )}
        </div>
    );
};

export default DataGrid;
