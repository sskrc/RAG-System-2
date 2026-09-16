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
        // `.vw-ground` rather than `.vw-shell`: the shell would also impose
        // `display: flex; flex-direction: column`, and the scrolling pane below
        // sizes itself with `calc(100% - 48px)` against this element's height.
        // As a shrinkable flex item that height stops being what it asks for, so
        // only the ground and the ink are taken from the vocabulary here.
        <div className="vw-ground" style={{ width: '100%', height: '100%', overflow: 'hidden', position: 'relative' }}>
            {/* The bar keeps its own `var(--space-6)` padding instead of the class's
                narrower one, because the 48px the pane below subtracts is this
                element's rendered height. */}
            <div className="vw-bar" style={{ padding: 'var(--space-6)' }}>
                <Share2 size={14} />
                <span className="vw-bar-title">{t('preview.specialized.structuralGraphView')}</span>
            </div>
            <div className="vw-scroll" style={{ width: '100%', height: 'calc(100% - 48px)', overflow: 'auto', padding: 'var(--space-10)' }}>
                <div style={{ position: 'relative', width: '1200px', height: '800px' }}>
                    <svg style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', pointerEvents: 'none' }}>
                        <defs>
                            {/* The edges and their arrowheads are chrome, not data: the
                                shader file says nothing about them, they are how this
                                viewer draws containment between the boxes it invented.
                                So they follow the theme, unlike the per-type node
                                colours below. */}
                            <marker id="arrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                                <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--border-strong)" />
                            </marker>
                        </defs>
                        {edges.map((edge, i) => (
                            <path
                                key={i}
                                d={`M ${edge.x1} ${edge.y1} C ${edge.x1 + 50} ${edge.y1}, ${edge.x2 - 50} ${edge.y2}, ${edge.x2} ${edge.y2}`}
                                fill="none"
                                stroke="var(--border-strong)"
                                strokeWidth="2"
                                markerEnd="url(#arrow)"
                            />
                        ))}
                    </svg>
                    {nodes.map(node => (
                        <div
                            key={node.id}
                            className="vw-card"
                            style={{
                                position: 'absolute',
                                left: node.x,
                                top: node.y,
                                width: '180px',
                                boxShadow: 'var(--shadow-md)',
                                userSelect: 'none'
                            }}
                        >
                            <div className="vw-card-label" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', borderBottom: '1px solid var(--border-color)', paddingBottom: 'var(--space-3)' }}>
                                {/* One colour per node type, and they are the graph's own
                                    data rather than app chrome - the same convention a
                                    shader graph editor uses - so they stay literal and
                                    do not move with the theme. */}
                                {node.type === 'shader' && <Box size={14} color="#4fc1ff" />}
                                {node.type === 'properties' && <Settings size={14} color="#d4d4d4" />}
                                {node.type === 'subshader' && <Layers size={14} color="#4ec9b0" />}
                                {node.type === 'pass' && <Code size={14} color="#ce9178" />}
                                <span style={{ fontWeight: 'var(--weight-semibold)' }}>{node.type}</span>
                            </div>
                            <div style={{ fontSize: 'var(--text-3)', wordBreak: 'break-all' }}>{node.label}</div>
                        </div>
                    ))}
                </div>
            </div>
        </div>
    );
};

export default UnityShaderGraphView;
