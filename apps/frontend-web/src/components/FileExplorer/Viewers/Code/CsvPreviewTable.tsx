import React, { useMemo } from 'react';
import type { EditorPreviewProps } from './editorPreviews';
import styles from './CsvPreviewTable.module.css';

/**
 * A CSV as a table, beside the editor. Unlike the paper previews this is not
 * a page of the document's own: the grid is the app tabulating rows, so it is
 * ordinary chrome and follows the theme (dark next to a dark editor).
 * `.vw-table` is the same grid the parquet, database and HAR viewers use.
 */
const CsvPreviewTable: React.FC<EditorPreviewProps> = ({ value }) => {
    // Mounted only while the table is on screen: this splits every line on each edit.
    const rows = useMemo(() => value.split(/\r?\n/).filter((line) => line.trim() !== '').map((line) => {
        const matches = line.match(/(".*?"|[^",\t]+|(?<=,|^)(?=,|$))/g);
        return matches ? matches.map((m) => m.replace(/^"|"$/g, '')) : [];
    }), [value]);
    return (
        <div className={styles.csvPane}>
            <table className={`vw-table vw-table--grid ${styles.csvTable}`}>
                <tbody>
                    {rows.map((row, i) => (
                        <tr key={i}>
                            {row.map((cell, j) => (
                                <td key={j} className={styles.csvCell}>
                                    {cell}
                                </td>
                            ))}
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
};

export default CsvPreviewTable;
