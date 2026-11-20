import React, { useMemo } from 'react';
import { isDrawableAsTable, parseDelimitedTable } from './delimitedText';

/** `fallback` is what the block is drawn as when it has too many cells to be a table. */
const DelimitedTable: React.FC<{ code: string; delimiter: string; hasHeader: boolean; fallback: React.ReactNode }> = ({ code, delimiter, hasHeader, fallback }) => {
    const rows = useMemo(() => parseDelimitedTable(code, delimiter), [code, delimiter]);

    if (rows.length === 0) {
        return null;
    }
    if (!isDrawableAsTable(rows)) {
        return fallback;
    }

    const headerRow = hasHeader ? rows[0] : null;
    const bodyRows = hasHeader ? rows.slice(1) : rows;

    return (
        <table>
            {headerRow && (
                <thead>
                    <tr>
                        {headerRow.map((cell, index) => (
                            <th key={index}>{cell}</th>
                        ))}
                    </tr>
                </thead>
            )}
            <tbody>
                {bodyRows.map((cells, rowIndex) => (
                    <tr key={rowIndex}>
                        {cells.map((cell, cellIndex) => (
                            <td key={cellIndex}>{cell}</td>
                        ))}
                    </tr>
                ))}
            </tbody>
        </table>
    );
};

export default DelimitedTable;
