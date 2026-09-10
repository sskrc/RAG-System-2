import React, { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronRight, ChevronDown, Layout, Code } from 'lucide-react';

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
    const [expanded, setExpanded] = useState(depth < 2);
    const hasChildren = node.children.length > 0;

    return (
        <div style={{ marginLeft: depth * 16 }}>
            <div
                style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '4px',
                    padding: '2px 4px',
                    cursor: hasChildren ? 'pointer' : 'default',
                    borderRadius: '4px',
                    transition: 'background 0.2s',
                    color: node.type === 'tag' ? '#569cd6' : '#9cdcfe'
                }}
                onClick={() => hasChildren && setExpanded(!expanded)}
                className="ui-dark-hover-soft"
            >
                {hasChildren ? (expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />) : <div style={{ width: 14 }} />}
                <span style={{ fontWeight: 600 }}>{node.name}</span>
                {Object.entries(node.attributes).map(([k, v]) => (
                    <span key={k} style={{ fontSize: '11px', opacity: 0.7, marginLeft: '8px' }}>
                        <span style={{ color: '#9cdcfe' }}>{k}</span>=
                        <span style={{ color: '#ce9178' }}>"{v}"</span>
                    </span>
                ))}
            </div>
            {expanded && hasChildren && (
                <div style={{ borderLeft: '1px solid #333', marginLeft: '7px', paddingLeft: '8px' }}>
                    {node.children.map((child, i) => (
                        <TreeNodeView key={i} node={child} depth={0} />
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
        <div style={{ width: '100%', height: '100%', background: '#1e1e1e', color: '#ccc', display: 'flex', flexDirection: 'column' }}>
            <div style={{ padding: '12px 16px', borderBottom: '1px solid #333', display: 'flex', gap: '8px', alignItems: 'center', fontSize: '13px', background: '#252526' }}>
                <Layout size={16} /> {t('preview.specialized.uiTreeTitleForType', { type: ext?.toUpperCase() })}
            </div>
            <div style={{ flex: 1, padding: '20px', overflowY: 'auto', fontFamily: 'var(--font-mono)', fontSize: '13px' }}>
                {treeData ? treeData.map((node, i) => (
                    <TreeNodeView key={i} node={node} depth={0} />
                )) : (
                    <div style={{ opacity: 0.5, display: 'flex', flexDirection: 'column', alignItems: 'center', marginTop: '100px', gap: '16px' }}>
                        <Code size={48} />
                        {t('preview.specialized.parseErrorEmpty')}
                    </div>
                )}
            </div>
        </div>
    );
};

export default UITreePreview;
