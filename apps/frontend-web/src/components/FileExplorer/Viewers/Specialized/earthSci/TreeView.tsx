import React from 'react';
import { useTranslation } from 'react-i18next';
import type { TreeNode } from './types';
import styles from './TreeView.module.css';

const Node: React.FC<{ node: TreeNode; depth: number }> = ({ node, depth }) => {
    const { t } = useTranslation();
    const label = t(`preview.earthSci.node.${node.label}`, { defaultValue: node.label });
    const head = (
        <>
            {node.swatch && <span className="vw-swatch" style={{ background: node.swatch }} />}
            <span className={styles.label}>{label}</span>
            {node.detail && <span className={styles.detail}>{node.detail}</span>}
        </>
    );
    if (node.children.length === 0) return <div className={styles.leaf}>{head}</div>;
    return (
        <details className={styles.node} open={depth < 3}>
            <summary className={styles.summary}>{head}<span className={styles.count}>{node.children.length}</span></summary>
            <div className="vw-tree-children">
                {node.children.map((c, i) => <Node key={`${c.label}-${i}`} node={c} depth={depth + 1} />)}
            </div>
        </details>
    );
};

const TreeView: React.FC<{ nodes: TreeNode[] }> = ({ nodes }) => (
    <div className={`vw-scroll ${styles.root}`}>
        {nodes.map((n, i) => <Node key={`${n.label}-${i}`} node={n} depth={0} />)}
    </div>
);

export default TreeView;
