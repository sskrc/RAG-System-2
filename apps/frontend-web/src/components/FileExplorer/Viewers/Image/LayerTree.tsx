import React from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { ChevronDown, ChevronRight, Eye, EyeOff, Lock } from 'lucide-react';
import styles from './LayerTree.module.css';

export interface LayerTreeNameMeta {
    label: string;
    badge?: string | null;
    fontWeight?: number;
    fontStyle?: 'normal' | 'italic';
    opacity?: number;
}

interface LayerTreeProps<T> {
    nodes: T[];
    expandedNodes: Set<number>;
    getId: (node: T) => number;
    getChildren: (node: T) => T[] | undefined;
    getHidden: (node: T) => boolean;
    getNameMeta: (node: T) => LayerTreeNameMeta;
    onToggleExpand: (id: number) => void;
    onToggleVisibility: (node: T) => void;
    canToggleVisibility?: (node: T) => boolean;
    isLocked?: (node: T) => boolean;
}

export function LayerTree<T>({
    nodes,
    expandedNodes,
    getId,
    getChildren,
    getHidden,
    getNameMeta,
    onToggleExpand,
    onToggleVisibility,
    canToggleVisibility,
    isLocked,
}: LayerTreeProps<T>) {
    const renderLayerNode = (node: T, depth: number = 0): React.ReactNode => {
        const nodeId = getId(node);
        const children = getChildren(node) ?? [];
        const hasChildren = children.length > 0;
        const isExpanded = expandedNodes.has(nodeId);
        const hidden = getHidden(node);
        const meta = getNameMeta(node);
        const locked = isLocked ? isLocked(node) : false;
        const toggleAllowed = canToggleVisibility ? canToggleVisibility(node) : true;

        const handleRowClick = () => {
            if (hasChildren) {
                onToggleExpand(nodeId);
                return;
            }
            if (toggleAllowed) {
                onToggleVisibility(node);
            }
        };

        const handleVisibilityClick = (e: React.MouseEvent) => {
            e.stopPropagation();
            if (toggleAllowed) {
                onToggleVisibility(node);
            }
        };

        return (
            <div key={nodeId} className="preview-layer-tree-node">
                <div
                    className="preview-layer-tree-row"
                    style={{ marginLeft: `${depth * 16}px` }}
                    onClick={handleRowClick}
                >
                    <div className="preview-layer-tree-chevron">
                        {hasChildren && (isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />)}
                    </div>

                    <div
                        className="preview-layer-tree-visibility"
                        onClick={handleVisibilityClick}
                        style={{ color: hidden ? 'var(--text-muted)' : 'var(--accent-primary)' }}
                    >
                        {locked ? <Lock size={14} /> : (hidden ? <EyeOff size={14} /> : <Eye size={14} />)}
                    </div>

                    <span
                        className="preview-layer-tree-name"
                        style={{
                            color: hidden ? 'var(--text-muted)' : 'var(--text-primary)',
                            fontWeight: meta.fontWeight ?? 'var(--weight-normal)',
                            fontStyle: meta.fontStyle ?? 'normal',
                            opacity: meta.opacity ?? 1,
                        }}
                    >
                        {meta.label}
                        {meta.badge && <span className="preview-layer-tree-badge">{meta.badge}</span>}
                    </span>
                </div>

                <AnimatePresence>
                    {hasChildren && isExpanded && (
                        <motion.div
                            initial={{ height: 0, opacity: 0 }}
                            animate={{ height: 'auto', opacity: 1 }}
                            exit={{ height: 0, opacity: 0 }}
                            className={styles.childNodes}
                        >
                            {children.map((child) => renderLayerNode(child, depth + 1))}
                        </motion.div>
                    )}
                </AnimatePresence>
            </div>
        );
    };

    return <>{nodes.map((node) => renderLayerNode(node))}</>;
}

export default LayerTree;
