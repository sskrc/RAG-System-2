import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Box, Code, Settings, Share2, Layers } from 'lucide-react';

interface ShaderNode {
    id: string;
    type: 'shader' | 'properties' | 'subshader' | 'pass' | 'program';
    label: string;
    children?: string[];
    data?: any;
    x?: number;
    y?: number;
}

interface UnityShaderGraphViewProps {
    value: string;
    filename: string;
}

export const UnityShaderGraphView: React.FC<UnityShaderGraphViewProps> = ({ value, filename }) => {
    const { t } = useTranslation();
    const nodes = useMemo(() => {
        const result: ShaderNode[] = [];

        // Very basic structural parsing
        const shaderMatch = value.match(/Shader\s+"([^"]+)"/);
        const shaderName = shaderMatch ? shaderMatch[1] : filename;

        result.push({ id: 'root', type: 'shader', label: shaderName, children: [] });

        if (value.includes('Properties')) {
            result.push({ id: 'props', type: 'properties', label: t('preview.specialized.objects') });
            result[0].children?.push('props');
        }

        // Extract SubShaders and Passes
        const subshaderRegex = /SubShader\s*{/g;
        let subIndex = 0;
        let match;

        while ((match = subshaderRegex.exec(value)) !== null) {
            const ssId = `ss_${subIndex}`;
            result.push({ id: ssId, type: 'subshader', label: `SubShader ${subIndex}`, children: [] });
            result[0].children?.push(ssId);

            // Look for Passes within some range (simplified)
            const remaining = value.slice(match.index);
            const passRegex = /Pass\s*{/g;
            let passIndex = 0;
            let pMatch;

            // This is a naive heuristic - in a real implementation we'd use a brace-balanced parser
            while ((pMatch = passRegex.exec(remaining.split('SubShader')[1] || '')) !== null && passIndex < 5) {
                const pId = `${ssId}_p_${passIndex}`;
                result.push({ id: pId, type: 'pass', label: `Pass ${passIndex}` });
                result.find(n => n.id === ssId)?.children?.push(pId);
                passIndex++;
                if (pMatch.index > 2000) break; // limit search range
            }

            subIndex++;
            if (subIndex > 5) break; // limit
        }

        // Compute simple layout
        const layoutNodes = (nodes: ShaderNode[]) => {
            const spacingX = 250;
            const spacingY = 120;

            const root = nodes.find(n => n.id === 'root');
            if (root) {
                root.x = 50;
                root.y = 200;

                let currentY = 50;
                root.children?.forEach(childId => {
                    const node = nodes.find(n => n.id === childId);
                    if (node) {
                        node.x = root.x! + spacingX;
                        node.y = currentY;

                        let childY = currentY - 30;
                        node.children?.forEach(ccId => {
                            const cNode = nodes.find(n => n.id === ccId);
                            if (cNode) {
                                cNode.x = node.x! + spacingX;
                                cNode.y = childY;
                                childY += spacingY / 2;
                            }
                        });

                        currentY += spacingY;
                    }
                });
            }
        };

        layoutNodes(result);
        return result;
    }, [value, filename, t]);

    const edges = useMemo(() => {
        const e: { x1: number, y1: number, x2: number, y2: number }[] = [];
        nodes.forEach(node => {
            if (node.children) {
                node.children.forEach(childId => {
                    const child = nodes.find(n => n.id === childId);
                    if (child && node.x !== undefined && child.x !== undefined) {
                        e.push({
                            x1: node.x + 180,
                            y1: node.y! + 25,
                            x2: child.x,
                            y2: child.y! + 25
                        });
                    }
                });
            }
        });
        return e;
    }, [nodes]);

    return (
        <div style={{ width: '100%', height: '100%', background: '#1a1a1a', overflow: 'hidden', position: 'relative' }}>
            <div style={{ padding: 'var(--space-6)', borderBottom: '1px solid #333', display: 'flex', gap: 'var(--space-4)', alignItems: 'center', color: '#888', fontSize: 'var(--text-2)' }}>
                <Share2 size={14} /> {t('preview.specialized.structuralGraphView')}
            </div>
            <div style={{ width: '100%', height: 'calc(100% - 48px)', overflow: 'auto', padding: 'var(--space-10)' }}>
                <div style={{ position: 'relative', width: '1200px', height: '800px' }}>
                    <svg style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', pointerEvents: 'none' }}>
                        <defs>
                            <marker id="arrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                                <path d="M 0 0 L 10 5 L 0 10 z" fill="#444" />
                            </marker>
                        </defs>
                        {edges.map((edge, i) => (
                            <path
                                key={i}
                                d={`M ${edge.x1} ${edge.y1} C ${edge.x1 + 50} ${edge.y1}, ${edge.x2 - 50} ${edge.y2}, ${edge.x2} ${edge.y2}`}
                                fill="none"
                                stroke="#444"
                                strokeWidth="2"
                                markerEnd="url(#arrow)"
                            />
                        ))}
                    </svg>
                    {nodes.map(node => (
                        <div
                            key={node.id}
                            style={{
                                position: 'absolute',
                                left: node.x,
                                top: node.y,
                                width: '180px',
                                background: '#252526',
                                border: '1px solid #444',
                                borderRadius: 'var(--radius-2)',
                                padding: 'var(--space-5)',
                                boxShadow: '0 4px 12px rgba(0,0,0,0.3)',
                                color: '#ccc',
                                userSelect: 'none'
                            }}
                        >
                            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', marginBottom: 'var(--space-4)', borderBottom: '1px solid #333', paddingBottom: 'var(--space-3)' }}>
                                {node.type === 'shader' && <Box size={14} color="#4fc1ff" />}
                                {node.type === 'properties' && <Settings size={14} color="#d4d4d4" />}
                                {node.type === 'subshader' && <Layers size={14} color="#4ec9b0" />}
                                {node.type === 'pass' && <Code size={14} color="#ce9178" />}
                                <span style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', color: '#aaa', textTransform: 'uppercase' }}>{node.type}</span>
                            </div>
                            <div style={{ fontSize: 'var(--text-3)', color: '#fff', wordBreak: 'break-all' }}>{node.label}</div>
                        </div>
                    ))}
                </div>
            </div>
        </div>
    );
};

export default UnityShaderGraphView;
