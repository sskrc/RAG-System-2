import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronRight } from 'lucide-react';
import styles from './TreeView.module.css';

// A collapsible tree with a filter. Rows are built only for open nodes, and a
// node with very many children shows the first ones and a button for the rest.

export interface TreeNode<T = unknown> {
    id: string;
    label: string;
    /** A dim caption after the label (an address, a count, a value). */
    meta?: string;
    data?: T;
    children?: TreeNode<T>[];
}

const CHILD_LIMIT = 300;

interface TreeViewProps<T> {
    roots: TreeNode<T>[];
    selectedId?: string | null;
    onSelect?: (node: TreeNode<T>) => void;
    /** Nodes up to this depth start open (the roots are depth 0). */
    openDepth?: number;
}

function collectOpen<T>(nodes: TreeNode<T>[], depth: number, maxDepth: number, into: Set<string>) {
    if (depth >= maxDepth) return;
    for (const n of nodes) {
        if (n.children?.length) {
            into.add(n.id);
            collectOpen(n.children, depth + 1, maxDepth, into);
        }
    }
}

/** Ids of the nodes that match the filter or have a descendant that does. */
function matching<T>(nodes: TreeNode<T>[], needle: string, into: Set<string>): boolean {
    let any = false;
    for (const n of nodes) {
        const own = n.label.toLowerCase().includes(needle) || (n.meta?.toLowerCase().includes(needle) ?? false);
        const below = n.children ? matching(n.children, needle, into) : false;
        if (own || below) { into.add(n.id); any = true; }
    }
    return any;
}

function TreeView<T>({ roots, selectedId = null, onSelect, openDepth = 1 }: TreeViewProps<T>) {
    const { t } = useTranslation();
    const [open, setOpen] = useState<Set<string>>(() => { const s = new Set<string>(); collectOpen(roots, 0, openDepth, s); return s; });
    const [more, setMore] = useState<Set<string>>(new Set());
    const [query, setQuery] = useState('');
    const needle = query.trim().toLowerCase();
    const hits = useMemo(() => {
        if (!needle) return null;
        const s = new Set<string>();
        matching(roots, needle, s);
        return s;
    }, [roots, needle]);

    const toggle = (id: string) => setOpen(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });

    const renderList = (nodes: TreeNode<T>[]): React.ReactNode => {
        const shown = hits ? nodes.filter(n => hits.has(n.id)) : nodes;
        return shown.map(n => {
            const kids = n.children ?? [];
            const isOpen = hits ? kids.length > 0 : open.has(n.id);
            return (
                <div key={n.id}>
                    <button
                        type="button"
                        className={`vw-row${selectedId === n.id ? ' is-active' : ''}`}
                        aria-expanded={kids.length ? isOpen : undefined}
                        onClick={() => { if (kids.length) toggle(n.id); onSelect?.(n); }}
                    >
                        {kids.length ? (isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />) : <span className={styles.spacer} />}
                        <span className="vw-row-name">{n.label}</span>
                        {n.meta && <span className="vw-row-count">{n.meta}</span>}
                    </button>
                    {isOpen && kids.length > 0 && (
                        <div className="vw-tree-children">
                            {renderChildren(n, kids)}
                        </div>
                    )}
                </div>
            );
        });
    };
    const renderChildren = (n: TreeNode<T>, kids: TreeNode<T>[]) => {
        const all = hits || more.has(n.id);
        const list = all ? kids : kids.slice(0, CHILD_LIMIT);
        return (
            <>
                {renderList(list)}
                {!all && kids.length > CHILD_LIMIT && (
                    <button type="button" className="ui-plain-button" onClick={() => setMore(prev => new Set(prev).add(n.id))}>
                        {t('preview.embedded.showMore', { count: kids.length - CHILD_LIMIT })}
                    </button>
                )}
            </>
        );
    };

    return (
        <div className={styles.root}>
            <div className={styles.bar}>
                <input
                    type="search" value={query} onChange={e => setQuery(e.target.value)}
                    placeholder={t('preview.embedded.filterTree')} aria-label={t('preview.embedded.filterTree')}
                    className={`vw-field ${styles.search}`}
                />
            </div>
            <div className={`vw-scroll ${styles.scroll}`}>{renderChildren({ id: '', label: '' }, roots)}</div>
        </div>
    );
}

export default TreeView;
