import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Maximize2, Minus, Network, Plus, Search } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import ViewModeTabs from '../Common/ViewModeTabs';
import { useCanvasViewport, type Viewport2D } from '../Common/useCanvasViewport';
import RawText from './hobbyData/RawText';
import { errorMessage, useParsedFile } from './hobbyData/useParsedFile';
import { indexGraph, placeNodes, type GraphIndex, type Placed } from './graphDiagram/layout';
import type { GraphData } from './graphDiagram/graphModel';
import { parseGraphFile, type ParsedGraph } from './graphDiagram/parseGraph';
import { GRAPH_EDGE, GRAPH_EDGE_ACTIVE, GRAPH_LABEL_HALO, GRAPH_NEIGHBOR, GRAPH_NODE, GRAPH_SELECTED, INK, PAPER } from './graphDiagram/palette';
import styles from './NetworkGraphPreview.module.css';

// Network graphs (GraphML, GEXF, GML, Pajek, GDF, Cytoscape): nodes and edges
// on a canvas, at the file's own coordinates when it has them and at a
// computed layout when it does not. Pan and zoom, pick a node to see its
// attributes and neighbours, search, and a table by degree.

interface NetworkGraphPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

type Tab = 'graph' | 'nodes' | 'raw';

const MAX_ROWS = 500;
const MAX_LIST = 60;
/** Edges are drawn with arrowheads only while there are few enough to see them. */
const ARROW_EDGES = 4000;
/** Labels of every node in view are drawn when no more than this many are. */
const LABEL_NODES = 120;

interface DrawState {
    selected: number;
    matches: ReadonlySet<number>;
    k: number;
}

function nodeRadii(g: GraphData, index: GraphIndex): Float32Array {
    const r = new Float32Array(g.nodes.length);
    const sizes = g.nodes.map(n => n.size).filter((s): s is number => s !== undefined && s > 0);
    const lo = sizes.length ? Math.min(...sizes) : 0;
    const hi = sizes.length ? Math.max(...sizes) : 0;
    let maxDegree = 1;
    for (let i = 0; i < r.length; i++) maxDegree = Math.max(maxDegree, index.degree[i]);
    for (let i = 0; i < r.length; i++) {
        const s = g.nodes[i].size;
        r[i] = s !== undefined && hi > lo ? 3 + (9 * (s - lo)) / (hi - lo) : 3 + 9 * Math.sqrt(index.degree[i] / maxDegree);
    }
    return r;
}

function boundsOf(placed: Placed): [number, number, number, number] {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < placed.x.length; i++) {
        x0 = Math.min(x0, placed.x[i]); x1 = Math.max(x1, placed.x[i]);
        y0 = Math.min(y0, placed.y[i]); y1 = Math.max(y1, placed.y[i]);
    }
    if (!Number.isFinite(x0)) return [0, 0, 1, 1];
    const pad = Math.max(x1 - x0, y1 - y0, 1) * 0.04;
    return [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
}

const GraphView: React.FC<{ filename: string; parsed: ParsedGraph }> = ({ filename, parsed }) => {
    const { t } = useTranslation();
    const graph = parsed.graph;
    const index = useMemo(() => indexGraph(graph), [graph]);
    const placed = useMemo(() => placeNodes(graph), [graph]);
    const radii = useMemo(() => nodeRadii(graph, index), [graph, index]);
    const bounds = useMemo(() => boundsOf(placed), [placed]);
    const [tab, setTab] = useState<Tab>('graph');
    const [selected, setSelected] = useState(-1);
    const [query, setQuery] = useState('');

    const q = query.trim().toLowerCase();
    const matches = useMemo(() => {
        if (q === '') return [];
        const out: number[] = [];
        graph.nodes.forEach((n, i) => {
            if (n.label.toLowerCase().includes(q) || n.id.toLowerCase().includes(q) || Object.values(n.attrs).some(v => v.toLowerCase().includes(q))) out.push(i);
        });
        return out;
    }, [graph, q]);
    const matchSet = useMemo(() => new Set(matches), [matches]);

    const stateRef = useRef<DrawState>({ selected: -1, matches: matchSet, k: 1 });
    useEffect(() => { stateRef.current.selected = selected; stateRef.current.matches = matchSet; });

    const draw = useCallback((ctx: CanvasRenderingContext2D, v: Viewport2D) => {
        const st = stateRef.current;
        st.k = v.k;
        const { x, y } = placed;
        const sel = st.selected;
        ctx.fillStyle = PAPER;
        ctx.fillRect(0, 0, v.w, v.h);
        const sx = (i: number) => x[i] * v.k + v.ox;
        const sy = (i: number) => y[i] * v.k + v.oy;
        const off = (ax: number, ay: number, bx: number, by: number) =>
            (ax < 0 && bx < 0) || (ay < 0 && by < 0) || (ax > v.w && bx > v.w) || (ay > v.h && by > v.h);

        ctx.lineWidth = 1;
        ctx.strokeStyle = GRAPH_EDGE;
        ctx.beginPath();
        for (const e of graph.edges) {
            if (e.s === sel || e.t === sel) continue;
            const ax = sx(e.s), ay = sy(e.s), bx = sx(e.t), by = sy(e.t);
            if (off(ax, ay, bx, by)) continue;
            ctx.moveTo(ax, ay);
            ctx.lineTo(bx, by);
        }
        ctx.stroke();
        if (sel >= 0) {
            ctx.strokeStyle = GRAPH_EDGE_ACTIVE;
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            for (const e of graph.edges) {
                if (e.s !== sel && e.t !== sel) continue;
                ctx.moveTo(sx(e.s), sy(e.s));
                ctx.lineTo(sx(e.t), sy(e.t));
            }
            ctx.stroke();
        }
        if (graph.directed && graph.edges.length <= ARROW_EDGES) {
            ctx.fillStyle = GRAPH_EDGE_ACTIVE;
            ctx.beginPath();
            for (const e of graph.edges) {
                if (!e.directed || e.s === e.t) continue;
                const ax = sx(e.s), ay = sy(e.s), bx = sx(e.t), by = sy(e.t);
                if (off(ax, ay, bx, by)) continue;
                const a = Math.atan2(by - ay, bx - ax);
                const tipX = bx - Math.cos(a) * (radii[e.t] + 1);
                const tipY = by - Math.sin(a) * (radii[e.t] + 1);
                ctx.moveTo(tipX, tipY);
                ctx.lineTo(tipX - 8 * Math.cos(a - 0.4), tipY - 8 * Math.sin(a - 0.4));
                ctx.lineTo(tipX - 8 * Math.cos(a + 0.4), tipY - 8 * Math.sin(a + 0.4));
            }
            ctx.fill();
        }

        const near = sel >= 0 ? new Set(index.neighbors[sel]) : null;
        const visible: number[] = [];
        let paint = '';
        for (let i = 0; i < graph.nodes.length; i++) {
            const px = sx(i), py = sy(i), r = radii[i];
            if (px < -r || py < -r || px > v.w + r || py > v.h + r) continue;
            visible.push(i);
            const fill = i === sel ? GRAPH_SELECTED : near?.has(i) || st.matches.has(i) ? GRAPH_NEIGHBOR : graph.nodes[i].color ?? GRAPH_NODE;
            if (fill !== paint) { ctx.fillStyle = fill; paint = fill; }
            ctx.beginPath();
            ctx.arc(px, py, r, 0, Math.PI * 2);
            ctx.fill();
        }
        if (sel >= 0) {
            ctx.strokeStyle = GRAPH_SELECTED;
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(sx(sel), sy(sel), radii[sel] + 3, 0, Math.PI * 2);
            ctx.stroke();
        }

        const labelled = visible.length <= LABEL_NODES
            ? visible
            : visible.filter(i => i === sel || near?.has(i) || st.matches.has(i)).slice(0, MAX_LIST);
        ctx.font = '11px sans-serif';
        ctx.textAlign = 'center';
        ctx.lineJoin = 'round';
        ctx.lineWidth = 3;
        for (const i of labelled) {
            const label = graph.nodes[i].label;
            ctx.strokeStyle = GRAPH_LABEL_HALO;
            ctx.strokeText(label, sx(i), sy(i) - radii[i] - 4);
            ctx.fillStyle = INK;
            ctx.fillText(label, sx(i), sy(i) - radii[i] - 4);
        }
    }, [graph, placed, radii, index]);

    const pick = useCallback(([wx, wy]: [number, number]) => {
        const reach = 12 / stateRef.current.k;
        let best = -1;
        let bestD = reach * reach;
        for (let i = 0; i < placed.x.length; i++) {
            const d = (placed.x[i] - wx) ** 2 + (placed.y[i] - wy) ** 2;
            if (d < bestD) { bestD = d; best = i; }
        }
        setSelected(best);
    }, [placed]);

    const { canvasRef, fit, requestDraw, centerOn, zoomCenter } = useCanvasViewport({ draw, onClick: pick });
    useEffect(() => { fit(bounds); }, [bounds, fit]);
    useEffect(() => { requestDraw(); }, [selected, matchSet, requestDraw]);

    const focus = (i: number) => {
        setSelected(i);
        setTab('graph');
        centerOn(placed.x[i], placed.y[i]);
    };
    const decode = useCallback(() => parsed.text, [parsed]);
    const methodKey = graph.positioned ? 'file' : placed.method;

    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <Network size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">
                    {graph.format} · {t('preview.graphDiagram.graph.stats', { nodes: graph.nodes.length.toLocaleString(), edges: graph.edges.length.toLocaleString() })}
                    {' · '}{graph.directed ? t('preview.graphDiagram.graph.directed') : t('preview.graphDiagram.graph.undirected')}
                </span>
                <div className="vw-bar-actions">
                    <ViewModeTabs
                        active={tab}
                        onChange={setTab}
                        items={[
                            { key: 'graph', label: t('preview.graphDiagram.graph.tabGraph') },
                            { key: 'nodes', label: t('preview.graphDiagram.graph.tabNodes') },
                            { key: 'raw', label: t('preview.graphDiagram.raw') },
                        ]}
                    />
                </div>
            </div>
            {graph.truncated && <div className="vw-note vw-note--ruled">{t('preview.graphDiagram.graph.truncated')}</div>}
            {tab === 'raw' && <RawText decode={decode} />}
            {tab === 'nodes' && <NodesTable graph={graph} index={index} query={q} selected={selected} onPick={focus} />}
            <div className={tab === 'graph' ? styles.body : styles.hidden}>
                <div className={styles.column}>
                    <label className={styles.search}>
                        <Search size={14} />
                        <input
                            className={`vw-field ${styles.searchInput}`}
                            value={query}
                            onChange={e => setQuery(e.target.value)}
                            placeholder={t('preview.graphDiagram.graph.search')}
                            aria-label={t('preview.graphDiagram.graph.search')}
                        />
                        {q !== '' && <span className={styles.count}>{t('preview.graphDiagram.graph.matches', { n: matches.length.toLocaleString() })}</span>}
                    </label>
                    <div className="vw-stage">
                        <canvas ref={canvasRef} className={styles.canvas} role="img" aria-label={t('preview.graphDiagram.graph.canvas')} />
                        <div className={`vw-plate ${styles.zoomControls}`}>
                            <button type="button" onClick={() => zoomCenter(1.3)} aria-label={t('preview.zoomIn')} title={t('preview.zoomIn')} className={`vw-media-btn ${styles.zoomButton}`}><Plus size={13} /></button>
                            <button type="button" onClick={() => zoomCenter(1 / 1.3)} aria-label={t('preview.zoomOut')} title={t('preview.zoomOut')} className={`vw-media-btn ${styles.zoomButton}`}><Minus size={13} /></button>
                            <button type="button" onClick={() => fit(bounds)} aria-label={t('preview.fitToScreen')} title={t('preview.fitToScreen')} className={`vw-media-btn ${styles.zoomButton}`}><Maximize2 size={13} /></button>
                        </div>
                    </div>
                </div>
                <aside className={`vw-scroll ${styles.panel}`}>
                    {selected >= 0
                        ? <NodeDetail graph={graph} index={index} node={selected} onPick={focus} />
                        : (
                            <>
                                <div className={styles.note}>{t(`preview.graphDiagram.graph.layout.${methodKey}`)}</div>
                                {q !== '' && (
                                    <div className={styles.list}>
                                        {matches.slice(0, MAX_LIST).map(i => (
                                            <button type="button" key={i} className="vw-row" onClick={() => focus(i)}>
                                                <span className="vw-row-name">{graph.nodes[i].label}</span>
                                                <span className="vw-row-count">{index.degree[i]}</span>
                                            </button>
                                        ))}
                                    </div>
                                )}
                                <div className={styles.note}>{t('preview.graphDiagram.graph.hint')}</div>
                            </>
                        )}
                </aside>
            </div>
        </div>
    );
};

const NodeDetail: React.FC<{ graph: GraphData; index: GraphIndex; node: number; onPick: (i: number) => void }> = ({ graph, index, node, onPick }) => {
    const { t } = useTranslation();
    const n = graph.nodes[node];
    const attrs = Object.entries(n.attrs);
    const neighbors = [...index.neighbors[node]].sort((a, b) => index.degree[b] - index.degree[a]);
    return (
        <div className={styles.detail}>
            <h3 className={styles.detailName}>{n.label}</h3>
            <div className="vw-kv">
                <span className="vw-kv-key">{t('preview.graphDiagram.graph.id')}</span>
                <span className="vw-kv-value">{n.id}</span>
                <span className="vw-kv-key">{t('preview.graphDiagram.graph.degree')}</span>
                <span className="vw-kv-value">
                    {graph.directed
                        ? t('preview.graphDiagram.graph.degreeDirected', { all: index.degree[node], in: index.inDegree[node], out: index.outDegree[node] })
                        : index.degree[node]}
                </span>
                {attrs.map(([k, v]) => (
                    <React.Fragment key={k}>
                        <span className="vw-kv-key">{k}</span>
                        <span className="vw-kv-value">{v}</span>
                    </React.Fragment>
                ))}
            </div>
            <div className="vw-section">{t('preview.graphDiagram.graph.neighbors')}<span className={styles.spacer} /><span>{neighbors.length}</span></div>
            <div className={styles.list}>
                {neighbors.slice(0, MAX_LIST).map(i => (
                    <button type="button" key={i} className="vw-row" onClick={() => onPick(i)}>
                        <span className="vw-row-name">{graph.nodes[i].label}</span>
                        <span className="vw-row-count">{index.degree[i]}</span>
                    </button>
                ))}
            </div>
        </div>
    );
};

const NodesTable: React.FC<{ graph: GraphData; index: GraphIndex; query: string; selected: number; onPick: (i: number) => void }> = ({ graph, index, query, selected, onPick }) => {
    const { t } = useTranslation();
    const rows = useMemo(() => {
        const all: number[] = [];
        graph.nodes.forEach((n, i) => {
            if (query === '' || n.label.toLowerCase().includes(query) || n.id.toLowerCase().includes(query)) all.push(i);
        });
        return all.sort((a, b) => index.degree[b] - index.degree[a] || a - b);
    }, [graph, index, query]);
    return (
        <div className={`vw-scroll ${styles.tableScroll}`}>
            <table className="vw-table vw-table--numeric">
                <thead>
                    <tr>
                        <th>{t('preview.graphDiagram.graph.label')}</th>
                        <th>{t('preview.graphDiagram.graph.id')}</th>
                        <th>{t('preview.graphDiagram.graph.degree')}</th>
                        {graph.directed && <th>{t('preview.graphDiagram.graph.in')}</th>}
                        {graph.directed && <th>{t('preview.graphDiagram.graph.out')}</th>}
                    </tr>
                </thead>
                <tbody>
                    {rows.slice(0, MAX_ROWS).map(i => (
                        <tr key={i}>
                            <td>
                                <button type="button" className={`ui-plain-button ${styles.nodeButton}`} aria-current={i === selected ? 'true' : undefined} onClick={() => onPick(i)}>
                                    {graph.nodes[i].label}
                                </button>
                            </td>
                            <td>{graph.nodes[i].id}</td>
                            <td>{index.degree[i]}</td>
                            {graph.directed && <td>{index.inDegree[i]}</td>}
                            {graph.directed && <td>{index.outDegree[i]}</td>}
                        </tr>
                    ))}
                </tbody>
            </table>
            {rows.length > MAX_ROWS && <div className="vw-note">{t('preview.graphDiagram.graph.moreRows', { n: (rows.length - MAX_ROWS).toLocaleString() })}</div>}
        </div>
    );
};

const NetworkGraphPreview: React.FC<NetworkGraphPreviewProps> = (props) => {
    const { t } = useTranslation();
    const state = useParsedFile<ParsedGraph>(props, parseGraphFile);
    if (state.status === 'error') return <StatusPane tone="error">{errorMessage(t, state.code, state.message)}</StatusPane>;
    if (state.status !== 'ready') return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    return <GraphView filename={props.filename} parsed={state.data} />;
};

export default NetworkGraphPreview;
