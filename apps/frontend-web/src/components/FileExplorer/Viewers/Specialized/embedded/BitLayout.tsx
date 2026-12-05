import React from 'react';
import styles from './BitLayout.module.css';

// Bit boxes in rows (register fields; the bytes of a CAN frame): neighbouring
// bits of one owner are one box with its name. Bit 0 of a row is on the right.

interface BitLayoutProps {
    rows: number;
    cols: number;
    /** Which owner holds the bit at `row` and `col` (col 0 is the left-most box), or null. */
    ownerAt: (row: number, col: number) => number | null;
    names: string[];
    rowLabel: (row: number) => string;
    /** The bit number written over column `col`. */
    colLabel: (col: number) => string;
}

const BitLayout: React.FC<BitLayoutProps> = ({ rows, cols, ownerAt, names, rowLabel, colLabel }) => {
    const grid = { gridTemplateColumns: `var(--space-11) repeat(${cols}, minmax(0, 1fr))` };
    const cells: React.ReactNode[] = [];
    for (let c = 0; c < cols; c++) cells.push(<div key={`h${c}`} className={styles.colHead}>{colLabel(c)}</div>);
    const body: React.ReactNode[] = [];
    for (let r = 0; r < rows; r++) {
        body.push(<div key={`r${r}`} className={styles.rowHead}>{rowLabel(r)}</div>);
        let c = 0;
        while (c < cols) {
            const owner = ownerAt(r, c);
            let end = c + 1;
            while (end < cols && ownerAt(r, end) === owner) end++;
            const span = end - c;
            body.push(
                <div
                    key={`${r}-${c}`}
                    className={`ui-text-ellipsis ${styles.cell} ${owner === null ? styles.empty : owner % 2 === 0 ? styles.toneA : styles.toneB}`}
                    style={{ gridColumn: `${c + 2} / span ${span}` }}
                    title={owner === null ? undefined : names[owner]}
                >
                    {owner === null ? '' : names[owner]}
                </div>,
            );
            c = end;
        }
    }
    return (
        <div className={styles.grid} style={grid} role="img" aria-label={names.join(', ')}>
            <div />
            {cells}
            {body}
        </div>
    );
};

export default BitLayout;
