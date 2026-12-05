import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Minus, Plus } from 'lucide-react';
import type { NodeGraph } from './dcc/types';
import SelectMenu from '../../../common/SelectMenu';
import { NODE_HEIGHT, NODE_WIDTH, layoutGraph } from './dcc/graphLayout';
import styles from './DccGraph.module.css';

interface DccGraphProps {
    graphs: NodeGraph[];
}

const ZOOMS = [0.25, 0.4, 0.6, 0.8, 1, 1.5, 2];
const MAX_LABEL = 22;

const clip = (s: string): string => (s.length > MAX_LABEL ? `${s.slice(0, MAX_LABEL - 1)}…` : s);

/** The node graphs of a file (MaterialX, Substance): boxes at the file's positions or by depth, curves for the connections. */
const DccGraph: React.FC<DccGraphProps> = ({ graphs }) => {
    const { t } = useTranslation();
    const [index, setIndex] = useState(0);
    const [zoom, setZoom] = useState(4);
    const graph = graphs[Math.min(index, graphs.length - 1)];
    const laid = useMemo(() => layoutGraph(graph), [graph]);
    const scale = ZOOMS[zoom];

    return (
        <div className={styles.root}>
            <div className={styles.toolbar}>
                {graphs.length > 1 && (
                    <div className={styles.names}>
                        <SelectMenu
                            compact
                            value={String(Math.min(index, graphs.length - 1))}
                            onChange={(v) => setIndex(Number(v))}
                            ariaLabel={t('preview.dcc.tab.graph')}
                            options={graphs.map((g, i) => ({ value: String(i), label: g.name, meta: String(g.nodes.length) }))}
                        />
                    </div>
                )}
                <div className={styles.zoom}>
                    <button
                        className="ui-tab-btn"
                        aria-label={t('preview.dcc.zoomOut')}
                        title={t('preview.dcc.zoomOut')}
                        disabled={zoom === 0}
                        onClick={() => setZoom((z) => Math.max(0, z - 1))}
                    >
                        <Minus size={13} />
                    </button>
                    <button
                        className="ui-tab-btn"
                        aria-label={t('preview.dcc.zoomIn')}
                        title={t('preview.dcc.zoomIn')}
                        disabled={zoom === ZOOMS.length - 1}
                        onClick={() => setZoom((z) => Math.min(ZOOMS.length - 1, z + 1))}
                    >
                        <Plus size={13} />
                    </button>
                </div>
            </div>
            <div className={`vw-scroll ${styles.canvas}`}>
                <svg
                    width={laid.width * scale}
                    height={laid.height * scale}
                    viewBox={`0 0 ${laid.width} ${laid.height}`}
                    role="img"
                    aria-label={graph.name}
                >
                    {graph.edges.map((e, i) => {
                        const a = laid.boxes.get(e.from);
                        const b = laid.boxes.get(e.to);
                        if (!a || !b) return null;
                        const x1 = a.x + NODE_WIDTH;
                        const y1 = a.y + NODE_HEIGHT / 2;
                        const x2 = b.x;
                        const y2 = b.y + NODE_HEIGHT / 2;
                        const bend = Math.max(30, Math.abs(x2 - x1) / 2);
                        return <path key={i} className={styles.edge} strokeWidth={1.4} d={`M${x1},${y1} C${x1 + bend},${y1} ${x2 - bend},${y2} ${x2},${y2}`} />;
                    })}
                    {graph.nodes.map((n) => {
                        const box = laid.boxes.get(n.id);
                        if (!box) return null;
                        return (
                            <g key={n.id} transform={`translate(${box.x},${box.y})`}>
                                <title>{n.sub ? `${n.label} (${n.sub})` : n.label}</title>
                                <rect className={styles.node} width={NODE_WIDTH} height={NODE_HEIGHT} rx={6} />
                                <text className={styles.label} fontSize={12} x={8} y={n.sub ? 16 : 24}>{clip(n.label)}</text>
                                {n.sub && <text className={styles.sub} fontSize={10} x={8} y={31}>{clip(n.sub)}</text>}
                            </g>
                        );
                    })}
                </svg>
            </div>
        </div>
    );
};

export default DccGraph;
