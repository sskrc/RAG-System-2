import React from 'react';
import styles from './SplitPane.module.css';

interface SplitPaneProps {
    /** The list beside the content (variables, tables, pages). */
    side: React.ReactNode;
    children: React.ReactNode;
}

/** A docked list on the left and the content beside it. */
const SplitPane: React.FC<SplitPaneProps> = ({ side, children }) => (
    <div className={styles.body}>
        <div className={`vw-panel vw-panel--left vw-scroll ${styles.side}`}>{side}</div>
        <div className={styles.main}>{children}</div>
    </div>
);

export default SplitPane;
