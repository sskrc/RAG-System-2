import React, { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { TreeNode } from './dcc/types';
import styles from './DccTree.module.css';

interface DccTreeProps {
    nodes: TreeNode[];
}

/** Levels open at first; below them a node opens on a click (its children are not drawn until then). */
const OPEN_DEPTH = 2;
/** Rows drawn under one node before the rest are summarised. */
const MAX_SIBLINGS = 400;

const Row: React.FC<{ node: TreeNode; depth: number }> = ({ node, depth }) => {
    const [open, setOpen] = useState(depth < OPEN_DEPTH);
    const children = node.children ?? [];
    const content = (
        <>
            <span className={styles.chevron}>
                {children.length > 0 ? (open ? <ChevronDown size={13} /> : <ChevronRight size={13} />) : null}
            </span>
            <span className="vw-row-name">{node.label}</span>
            {node.detail && <span className={`vw-row-count ui-text-ellipsis ${styles.detail}`}>{node.detail}</span>}
        </>
    );
    return (
        <li>
            {children.length > 0 ? (
                <button className="vw-row" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{content}</button>
            ) : (
                <div className={styles.leaf}>{content}</div>
            )}
            {open && children.length > 0 && (
                <ul className={`vw-tree-children ${styles.children}`}>
                    {children.slice(0, MAX_SIBLINGS).map((child, i) => <Row key={i} node={child} depth={depth + 1} />)}
                    {children.length > MAX_SIBLINGS && <li className={styles.more}>+{children.length - MAX_SIBLINGS}</li>}
                </ul>
            )}
        </li>
    );
};

/** A tree of labelled rows: the structure of a scene or a chunked file. */
const DccTree: React.FC<DccTreeProps> = ({ nodes }) => (
    <ul className={styles.root}>
        {nodes.slice(0, MAX_SIBLINGS).map((node, i) => <Row key={i} node={node} depth={0} />)}
    </ul>
);

export default DccTree;
