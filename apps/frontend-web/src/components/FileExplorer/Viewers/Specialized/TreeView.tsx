import React from 'react';
import { useTranslation } from 'react-i18next';
import type { TreeNode } from './gameAsset/report';
import styles from './TreeView.module.css';

const OPEN_DEPTH = 1;

const Node: React.FC<{ node: TreeNode; depth: number }> = ({ node, depth }) => {
    const { t } = useTranslation();
    const head = (
        <>
            <span className={styles.label}>{node.label}</span>
            {node.tag && <span className={styles.tag}>{node.tag}</span>}
            {node.value !== undefined && <span className={styles.value}>{node.value}</span>}
            {node.total !== undefined && node.children === undefined && <span className={styles.tag}>{node.total}</span>}
        </>
    );
    if (!node.children?.length) return <div className={styles.leaf}>{head}</div>;
    const hidden = node.total !== undefined ? node.total - node.children.length : 0;
    return (
        <details open={depth < OPEN_DEPTH} className={styles.node}>
            <summary className={styles.summary}>{head}</summary>
            <div className="vw-tree-children">
                {node.children.map((c, i) => <Node key={i} node={c} depth={depth + 1} />)}
                {hidden > 0 && <div className={styles.tag}>{t('preview.gameAsset.moreChildren', { count: hidden })}</div>}
            </div>
        </details>
    );
};

/** A collapsible tree (scene nodes, NBT tags); the first level starts open. */
const TreeView: React.FC<{ root: TreeNode }> = ({ root }) => <div className={styles.tree}><Node node={root} depth={0} /></div>;

export default TreeView;
