import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Circle, GitBranch, Minus, Plus, Search } from 'lucide-react';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { NARROW_BREAKPOINT, useElementSize, useElementWidth } from '../Common/useElementWidth';
import StatusPane from '../../../common/StatusPane';
import { useContentUrl } from '../Common/ShareContext';
import { fetchHead } from '../../../../lib/rangeBuffer';
import { AlignmentError, parseNexus, type AlignmentFile } from './genomics/alignment';
import { TREE } from './genomics/palette';
import { layoutTree, leafNames, parseNewick, parsePhyloXml, TreeError, type LaidNode, type ParsedTree } from './genomics/tree';
import { AlignmentView } from './AlignmentPreview';
import styles from './PhylogenyPreview.module.css';

// Phylogenetic trees (Newick, NHX, PhyloXML, NEXUS TREES) drawn as SVG:
// rectangular or circular, with branch lengths (phylogram) or without
// (cladogram). Click a clade's node to fold it; the NEXUS DATA / CHARACTERS
// block is shown as an alignment.

interface PhylogenyPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

type Tab = 'tree' | 'alignment' | 'raw';
type Shape = 'rect' | 'circular';

interface Loaded {
    trees: ParsedTree[];
    alignment: AlignmentFile | null;
    raw: string;
    truncated: boolean;
}

const MAX_BYTES = 64 * 1024 * 1024;
/** Nodes that get a clickable fold handle at most. */
const MAX_HANDLES = 4000;
const ROW_HEIGHTS = [3, 6, 10, 14, 20, 28];
const LABEL_CHAR = 6.6;
const MARGIN = 14;

const num = (v: number) => +v.toFixed(2);
const polar = (r: number, a: number): [number, number] => [r * Math.cos(a), r * Math.sin(a)];

const labelOf = (ln: LaidNode): string => (ln.collapsed ? `${ln.node.name || leafNames(ln.node, 1)[0] || ''} (${ln.hidden})` : ln.node.name);

const TreeSvg: React.FC<{
    tree: ParsedTree;
    shape: Shape;
    lengths: boolean;
    support: boolean;
    labels: boolean;
    rowIndex: number;
    width: number;
    height: number;
    query: string;
    collapsed: ReadonlySet<number>;
    onToggle: (id: number) => void;
}> = ({ tree, shape, lengths, support, labels, rowIndex, width, height, query, collapsed, onToggle }) => {
    const { t } = useTranslation();
    const layout = useMemo(() => layoutTree(tree, lengths, collapsed), [tree, lengths, collapsed]);
    const tips = layout.tips;
    const showLabels = labels && tips.length <= 3000;
    const maxLabel = showLabels ? Math.min(240, Math.max(...tips.map(tp => labelOf(tp).length), 1) * LABEL_CHAR) : 0;
    const q = query.trim().toLowerCase();
    const matches = (ln: LaidNode) => q !== '' && labelOf(ln).toLowerCase().includes(q);
    const rowH = ROW_HEIGHTS[rowIndex];

    let w: number;
    let h: number;
    let d = '';
    const texts: React.ReactNode[] = [];
    const handles: React.ReactNode[] = [];
    const supports: React.ReactNode[] = [];
    let ox = MARGIN;
    let oy = MARGIN;
    let scaleBar: { px: number; value: number } | null = null;
    const withHandles = layout.nodes.length <= MAX_HANDLES;
    const nodeName = (ln: LaidNode) => ln.node.name || ln.node.support || t('preview.genomics.unnamedClade');

    if (shape === 'rect') {
        const plotW = Math.max(120, width - maxLabel - MARGIN * 2 - 12);
        w = plotW + maxLabel + MARGIN * 2 + 12;
        h = Math.max(height, tips.length * rowH + MARGIN * 2 + 24);
        const plotH = h - MARGIN * 2 - 24;
        const xs = (ln: LaidNode) => ln.x * plotW;
        const ys = (ln: LaidNode) => (tips.length > 1 ? ln.y * (plotH - rowH) + rowH / 2 : plotH / 2);
        for (const ln of layout.nodes) {
            if (!ln.leaf && ln.children.length) {
                d += `M${num(xs(ln))} ${num(ys(ln.children[0]))}V${num(ys(ln.children[ln.children.length - 1]))}`;
                for (const c of ln.children) d += `M${num(xs(ln))} ${num(ys(c))}H${num(xs(c))}`;
            }
        }
        if (layout.span > 0) {
            const value = niceLen(layout.span * 0.2);
            scaleBar = { px: (value / layout.span) * plotW, value };
        }
        for (const ln of layout.nodes) {
            const x = xs(ln);
            const y = ys(ln);
            if (ln.leaf) {
                if (ln.collapsed) d += `M${num(x)} ${num(y)}l12 -${num(Math.max(3, rowH / 2))}v${num(Math.max(6, rowH))}z`;
                if (showLabels) {
                    texts.push(
                        <text key={ln.node.id} x={x + (ln.collapsed ? 16 : 5)} y={y} className={`${styles.leaf}${matches(ln) ? ` ${styles.hit}` : ''}`} dominantBaseline="central">
                            <title>{[labelOf(ln), ...Object.entries(ln.node.props).map(([k, v]) => `${k}=${v}`)].join('\n')}</title>
                            {labelOf(ln)}
                        </text>,
                    );
                }
            }
            if (support && ln.node.support && !ln.leaf && tips.length <= 800) {
                supports.push(<text key={`s${ln.node.id}`} x={x - 3} y={y - 3} textAnchor="end" className={styles.support}>{ln.node.support}</text>);
            }
            if (withHandles && ln.node.children.length && ln.parent) {
                handles.push(
                    <circle key={`h${ln.node.id}`} cx={x} cy={y} r={Math.max(3, Math.min(5, rowH / 2))} className={styles.handle} role="button" tabIndex={0}
                        aria-label={`${ln.collapsed ? t('preview.genomics.expandClade') : t('preview.genomics.collapseClade')}: ${nodeName(ln)}`}
                        onClick={() => onToggle(ln.node.id)}
                        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggle(ln.node.id); } }}>
                        <title>{nodeName(ln)}</title>
                    </circle>,
                );
            }
        }
    } else {
        const radius = Math.max(60, Math.min(width, Math.max(height, 400)) / 2 - maxLabel - MARGIN);
        const size = (radius + maxLabel + MARGIN) * 2;
        w = size;
        h = size;
        ox = size / 2;
        oy = size / 2;
        const tau = Math.PI * 2 * (tips.length > 1 ? (tips.length - 1) / tips.length : 1);
        for (const ln of layout.nodes) {
            if (!ln.leaf && ln.children.length) {
                const r = ln.x * radius;
                const a0 = ln.children[0].y * tau;
                const a1 = ln.children[ln.children.length - 1].y * tau;
                const [sx, sy] = polar(r, a0);
                const [ex, ey] = polar(r, a1);
                if (a1 > a0) d += `M${num(sx)} ${num(sy)}A${num(r)} ${num(r)} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${num(ex)} ${num(ey)}`;
                for (const c of ln.children) {
                    const [px, py] = polar(r, c.y * tau);
                    const [cx, cy] = polar(c.x * radius, c.y * tau);
                    d += `M${num(px)} ${num(py)}L${num(cx)} ${num(cy)}`;
                }
            }
            if (ln.leaf && showLabels) {
                const a = ln.y * tau;
                const [x, y] = polar(ln.x * radius + 5, a);
                const flip = Math.cos(a) < 0;
                const deg = (a * 180) / Math.PI;
                texts.push(
                    <text key={ln.node.id} x={0} y={0} transform={`translate(${num(x)} ${num(y)}) rotate(${num(flip ? deg + 180 : deg)})`} textAnchor={flip ? 'end' : 'start'}
                        className={`${styles.leaf}${matches(ln) ? ` ${styles.hit}` : ''}`} dominantBaseline="central">
                        <title>{labelOf(ln)}</title>
                        {labelOf(ln)}
                    </text>,
                );
            }
            if (withHandles && ln.node.children.length && ln.parent) {
                const [x, y] = polar(ln.x * radius, ln.y * tau);
                handles.push(
                    <circle key={`h${ln.node.id}`} cx={num(x)} cy={num(y)} r={3} className={styles.handle} role="button" tabIndex={0}
                        aria-label={`${ln.collapsed ? t('preview.genomics.expandClade') : t('preview.genomics.collapseClade')}: ${nodeName(ln)}`}
                        onClick={() => onToggle(ln.node.id)}
                        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggle(ln.node.id); } }}>
                        <title>{nodeName(ln)}</title>
                    </circle>,
                );
            }
        }
        if (layout.span > 0) {
            const value = niceLen(layout.span * 0.2);
            scaleBar = { px: (value / layout.span) * radius, value };
        }
    }
    return (
        <svg width={w} height={h + (scaleBar ? 24 : 0)} role="img" aria-label={t('preview.genomics.treeLabel', { name: tree.name })} className={styles.svg}>
            <g transform={`translate(${ox} ${oy})`}>
                <path d={d} className={styles.branch} />
                {supports}
                {handles}
                {texts}
            </g>
            {scaleBar && (
                <g transform={`translate(${MARGIN} ${h - 4})`}>
                    <path d={`M0 0H${num(scaleBar.px)}M0 -3V3M${num(scaleBar.px)} -3V3`} className={styles.branch} />
                    <text x={num(scaleBar.px) + 6} y={0} dominantBaseline="central" className={styles.support}>{+scaleBar.value.toPrecision(2)}</text>
                </g>
            )}
        </svg>
    );
};

function niceLen(v: number): number {
    if (!(v > 0)) return 1;
    const p = 10 ** Math.floor(Math.log10(v));
    const m = v / p;
    return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
}

const PhylogenyPreview: React.FC<PhylogenyPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const url = useContentUrl(fileUuid, { shareToken });
    const loadKey = `${fileUuid}|${shareToken ?? ''}`;
    const rootRef = useRef<HTMLDivElement>(null);
    const bodyRef = useRef<HTMLDivElement>(null);
    const narrow = useElementWidth(rootRef) < NARROW_BREAKPOINT;
    const body = useElementSize(bodyRef);
    const [load, setLoad] = useState<{ key: string; loaded?: Loaded; error?: string } | null>(null);
    const [tabPref, setTab] = useState<Tab>('tree');
    const [treeIndex, setTreeIndex] = useState(0);
    const [shape, setShape] = useState<Shape>('rect');
    const [lengths, setLengths] = useState(true);
    const [support, setSupport] = useState(true);
    const [labels, setLabels] = useState(true);
    const [rowIndex, setRowIndex] = useState(3);
    const [query, setQuery] = useState('');
    const [folds, setFolds] = useState<{ key: string; ids: Set<number> }>({ key: '', ids: new Set() });

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        (async () => {
            try {
                const head = await fetchHead(url, MAX_BYTES, { signal });
                await new Promise(r => setTimeout(r, 0));
                const text = new TextDecoder().decode(head.bytes);
                const n = filename.toLowerCase();
                let trees: ParsedTree[] = [];
                let alignment: AlignmentFile | null = null;
                if (/\.(nex|nexus)$/.test(n)) {
                    const nx = parseNexus(text, head.truncated);
                    trees = nx.trees;
                    alignment = nx.alignment;
                } else if (n.endsWith('.phyloxml')) {
                    trees = parsePhyloXml(text);
                } else {
                    trees = parseNewick(text);
                }
                if (!signal.aborted) setLoad({ key: loadKey, loaded: { trees, alignment, raw: text.slice(0, 256 * 1024), truncated: head.truncated } });
            } catch (e) {
                if (!signal.aborted) setLoad({ key: loadKey, error: e instanceof TreeError || e instanceof AlignmentError ? e.code : e instanceof Error ? e.message : String(e) });
            }
        })();
        return () => controller.abort();
    }, [url, filename, loadKey]);

    const current = load && load.key === loadKey ? load : null;
    if (!current) return <div ref={rootRef} className="vw-shell"><StatusPane tone="loading">{t('preview.genomics.parsing')}</StatusPane></div>;
    if (current.error || !current.loaded) {
        const code = current.error ?? '';
        const text = ['EMPTY', 'NOT_TREE', 'TOO_LARGE', 'BAD_XML', 'NOT_ALIGNMENT'].includes(code) ? t(`preview.genomics.err_${code}`) : t('preview.genomics.errOther', { message: code });
        return <div ref={rootRef} className="vw-shell"><StatusPane tone="error">{text}</StatusPane></div>;
    }
    const loaded = current.loaded;
    const hasTrees = loaded.trees.length > 0;
    const hasAlignment = !!loaded.alignment;
    const tab: Tab = (tabPref === 'tree' && !hasTrees) ? (hasAlignment ? 'alignment' : 'raw') : (tabPref === 'alignment' && !hasAlignment) ? 'tree' : tabPref;
    const tree = loaded.trees[Math.min(treeIndex, loaded.trees.length - 1)];
    const foldKey = `${loadKey}#${treeIndex}`;
    const collapsed = folds.key === foldKey ? folds.ids : new Set<number>();
    const toggle = (id: number) => setFolds(prev => {
        const ids = new Set(prev.key === foldKey ? prev.ids : []);
        if (ids.has(id)) ids.delete(id); else ids.add(id);
        return { key: foldKey, ids };
    });
    const tabItems: { key: Tab; label: string }[] = [
        ...(hasTrees ? [{ key: 'tree' as Tab, label: t('preview.genomics.tabTree') }] : []),
        ...(hasAlignment ? [{ key: 'alignment' as Tab, label: t('preview.genomics.tabAlignment') }] : []),
        { key: 'raw', label: t('preview.genomics.tabRaw') },
    ];

    return (
        <div ref={rootRef} className="vw-shell">
            <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                <GitBranch size={15} />
                <span className="vw-bar-title">{filename}</span>
                {!narrow && tree && <span className="vw-bar-note">{t('preview.genomics.treeSummary', { leaves: tree.leafCount.toLocaleString(), nodes: tree.nodeCount.toLocaleString() })}</span>}
                <div className="vw-bar-tabs"><ViewModeTabs active={tab} items={tabItems} onChange={setTab} stretch={narrow} /></div>
            </div>
            {loaded.truncated && <div className="vw-note vw-note--ruled">{t('preview.genomics.truncated')}</div>}
            {tab === 'tree' && tree && (
                <>
                    <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                        {loaded.trees.length > 1 && (
                            <select className="vw-field" value={treeIndex} onChange={e => setTreeIndex(Number(e.target.value))} aria-label={t('preview.genomics.treeSelect')}>
                                {loaded.trees.slice(0, 500).map((tr, i) => <option key={i} value={i}>{tr.name} ({tr.leafCount})</option>)}
                            </select>
                        )}
                        <ViewModeTabs<Shape> active={shape} onChange={setShape} items={[{ key: 'rect', label: t('preview.genomics.rect') }, { key: 'circular', label: <><Circle size={11} /> {t('preview.genomics.circular')}</> }]} />
                        <button type="button" className={`ui-tab-btn${lengths && tree.hasLengths ? ' is-active' : ''}`} aria-pressed={lengths && tree.hasLengths} disabled={!tree.hasLengths} onClick={() => setLengths(l => !l)}>{t('preview.genomics.branchLengths')}</button>
                        <button type="button" className={`ui-tab-btn${support ? ' is-active' : ''}`} aria-pressed={support} onClick={() => setSupport(s => !s)}>{t('preview.genomics.supportValues')}</button>
                        <button type="button" className={`ui-tab-btn${labels ? ' is-active' : ''}`} aria-pressed={labels} onClick={() => setLabels(l => !l)}>{t('preview.genomics.leafLabels')}</button>
                        <div className="vw-bar-actions">
                            <Search size={13} />
                            <input className={`vw-field ${styles.search}`} value={query} onChange={e => setQuery(e.target.value)} placeholder={t('preview.genomics.findLeaf')} aria-label={t('preview.genomics.findLeaf')} />
                            {shape === 'rect' && (
                                <>
                                    <button type="button" className="ui-tab-btn" disabled={rowIndex === 0} onClick={() => setRowIndex(i => Math.max(0, i - 1))} aria-label={t('preview.genomics.rowSmaller')} title={t('preview.genomics.rowSmaller')}><Minus size={13} /></button>
                                    <button type="button" className="ui-tab-btn" disabled={rowIndex === ROW_HEIGHTS.length - 1} onClick={() => setRowIndex(i => Math.min(ROW_HEIGHTS.length - 1, i + 1))} aria-label={t('preview.genomics.rowLarger')} title={t('preview.genomics.rowLarger')}><Plus size={13} /></button>
                                </>
                            )}
                            {collapsed.size > 0 && <button type="button" className="ui-tab-btn" onClick={() => setFolds({ key: foldKey, ids: new Set() })}>{t('preview.genomics.expandAll')}</button>}
                        </div>
                    </div>
                    <div ref={bodyRef} className={`vw-scroll ${styles.treeBody}`}>
                        {body.width > 0 && (
                            <TreeSvg
                                tree={tree} shape={shape} lengths={lengths} support={support} labels={labels} rowIndex={rowIndex}
                                width={Math.floor(body.width)} height={Math.floor(body.height)} query={query} collapsed={collapsed} onToggle={toggle}
                            />
                        )}
                    </div>
                    <div className={`vw-note vw-note--ruled-top ${styles.legend}`}>
                        <span className="vw-swatch" style={{ background: TREE.support }} /> {t('preview.genomics.supportValues')}
                        {tree.rooted !== null && <> · {tree.rooted ? t('preview.genomics.rooted') : t('preview.genomics.unrooted')}</>}
                        {tree.leafCount > 3000 && <> · {t('preview.genomics.labelsHidden')}</>}
                    </div>
                </>
            )}
            {tab === 'alignment' && loaded.alignment && <AlignmentView file={loaded.alignment} />}
            {tab === 'raw' && <div className="vw-scroll"><pre className={styles.pre}>{loaded.raw}</pre></div>}
        </div>
    );
};

export default PhylogenyPreview;
