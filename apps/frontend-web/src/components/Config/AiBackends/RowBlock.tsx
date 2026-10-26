import React from 'react';
import styles from './RowBlock.module.css';

/**
 * One block of an open row: its title in the left column, its fields in two
 * columns on the right (a wide field spans both). Every block lines up on the
 * same two columns, so the open row reads as one form, not as boxes of
 * different widths (ai-backends-row-layout-2026-10-26.md).
 */
const RowBlock: React.FC<{
    title: string;
    /** `stack` for a block that is not fields (the credits). */
    layout?: 'fields' | 'stack';
    children: React.ReactNode;
}> = ({ title, layout = 'fields', children }) => (
    <div className={styles.block}>
        <h4 className={styles.title}>{title}</h4>
        <div className={layout === 'fields' ? styles.fields : styles.stack}>{children}</div>
    </div>
);

export default RowBlock;
