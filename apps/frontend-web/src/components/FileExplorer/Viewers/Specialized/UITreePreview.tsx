import React, { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronRight, ChevronDown, Layout, Code } from 'lucide-react';
import styles from './UITreePreview.module.css';

interface UITreePreviewProps {
    value: string;
    filename: string;
}

interface TreeNode {
    name: string;
    attributes: Record<string, string>;
    children: TreeNode[];
    type: string;
}

const TreeNodeView: React.FC<{ node: TreeNode; depth: number }> = ({ node, depth }) => {
    // The first two levels open. `depth` is only for this: the indent is
    // `.vw-tree-children`, per level, so the node itself adds none.
    const [expanded, setExpanded] = useState(depth < 2);
    const hasChildren = node.children.length > 0;

    // An element name is the document's markup speaking, not the app, so it
    // takes a syntax role rather than `--text-primary`: a tag is the keyword
    // role, anything else the key/attribute one. `.vw-row` is declared before
    // `.vw-syn-*` in viewers.css, so its `color: inherit` loses to whichever
    // role lands here, which is what we want.
    const rowClass = `vw-row ${node.type === 'tag' ? 'vw-syn-keyword' : 'vw-syn-key'} ${hasChildren ? styles.nodeRowExpandable : styles.nodeRowLeaf}`;
    const label = (
        <>
            {/* Not `.vw-row-name`: the attribute list trails the name inside the
                same row, and a name that grows to fill the row would shove it
                against the trailing edge. */}
            <span className={styles.nodeName}>{node.name}</span>
            {Object.entries(node.attributes).map(([k, v]) => (
                <span key={k} className={styles.attribute}>
                    <span className="vw-syn-key">{k}</span>=
                    <span className="vw-syn-string">"{v}"</span>
                </span>
            ))}
        </>
    );

    return (
        <div>
            {/* Only an element with children opens; the rest is a line of text. */}
            {hasChildren ? (
                <button type="button" onClick={() => setExpanded(!expanded)} aria-expanded={expanded} className={rowClass}>
                    {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    {label}
                </button>
            ) : (
                <div className={rowClass}>
                    <span className={styles.chevronSpacer} />
                    {label}
                </div>
            )}
            {expanded && hasChildren && (
                <div className="vw-tree-children">
                    {node.children.map((child, i) => (
                        // Every child used to get depth 0, so the whole tree
                        // opened at once instead of two levels (PA-275).
                        <TreeNodeView key={i} node={child} depth={depth + 1} />
                    ))}
                </div>
            )}
        </div>
    );
};

export const UITreePreview: React.FC<UITreePreviewProps> = ({ value, filename }) => {
    const { t } = useTranslation();
    const ext = filename.split('.').pop()?.toLowerCase();

    const treeData = useMemo(() => {
        if (!value.trim()) return null;

        if (ext === 'qml') {
            // Very basic QML parser (regex-based for tree structure)
            const result: TreeNode[] = [];
            const stack: TreeNode[] = [];
            const lines = value.split('\n');

            lines.forEach(line => {
                const trimmed = line.trim();
                if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('import')) return;

                // Match "Name {" or "Name: {"
                const match = trimmed.match(/^([a-zA-Z0-9_.\s]+)\s*{/);
                if (match) {
                    const node: TreeNode = {
                        name: match[1].trim(),
                        attributes: {},
                        children: [],
                        type: 'tag'
                    };
                    if (stack.length > 0) {
                        stack[stack.length - 1].children.push(node);
                    } else {
                        result.push(node);
                    }
                    stack.push(node);
                } else if (trimmed === '}') {
                    stack.pop();
                } else if (!trimmed.includes('{')) {
                    // Property: value
                    const propMatch = trimmed.match(/^([a-zA-Z0-9_]+)\s*:\s*(.+)/);
                    if (propMatch && stack.length > 0) {
                        stack[stack.length - 1].attributes[propMatch[1]] = propMatch[2].replace(/;$/, '');
                    }
                }
            });
            return result;
        } else {
            // XML-based (XIB, UI, Dialog, etc.)
            try {
                const parser = new DOMParser();
                const xmlDoc = parser.parseFromString(value, 'application/xml');
                const parseElement = (el: Element): TreeNode => {
                    const attrs: Record<string, string> = {};
                    for (let i = 0; i < el.attributes.length; i++) {
                        const attr = el.attributes[i];
                        attrs[attr.name] = attr.value;
                    }
                    return {
                        name: el.tagName,
                        attributes: attrs,
                        children: Array.from(el.children).map(child => parseElement(child)),
                        type: 'tag'
                    };
                };
                return [parseElement(xmlDoc.documentElement)];
            } catch (e) {
                console.error('XML Parse Error:', e);
                return null;
            }
        }
    }, [value, ext]);

    return (
        <div className="vw-shell">
            <div className="vw-bar">
                <Layout size={16} />
                <span className="vw-bar-title">{t('preview.specialized.uiTreeTitleForType', { type: ext?.toUpperCase() })}</span>
            </div>
            {/* The tree is the file's own markup laid out as code, which is exactly
                what `.vw-code` names: the mono face and the plain syntax ink the
                `.vw-syn-*` roles below sit in. */}
            <div className={`vw-code vw-scroll ${styles.tree}`}>
                {treeData ? treeData.map((node, i) => (
                    <TreeNodeView key={i} node={node} depth={0} />
                )) : (
                    <div className="status-pane status-pane--stacked">
                        <Code size={48} />
                        {t('preview.specialized.parseErrorEmpty')}
                    </div>
                )}
            </div>
        </div>
    );
};

export default UITreePreview;
