import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch } from '../../../../lib/api';
import { sanitizeSvgElement } from '../../../../utils/svgSanitize';
import StatusPane from '../../../common/StatusPane';
import { NARROW_BREAKPOINT, useElementWidth } from '../Common/useElementWidth';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { useContentUrl } from '../Common/ShareContext';
import { parseNuke, type NukeScope, type NukeScript } from './nuke/parse';
import { GRAPH_EDGE, GRAPH_INK, nodeFill } from './nuke/palette';
import styles from './NukePreview.module.css';

// Foundry Nuke script (.nk): the node graph drawn by Graphviz (WebAssembly),
// inputs as edges, and the knobs of the node the reader picks.

interface NukePreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

type Tab = 'graph' | 'nodes' | 'source';

const MAX_BYTES = 32 * 1024 * 1024;
const MAX_DRAWN = 1500;
const HIDDEN_CLASSES = new Set(['BackdropNode', 'StickyNote']);
const VALUE_CAP = 600;

const q = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`;

function toDot(scope: NukeScope): string {
    const nodes = scope.nodes.filter((n) => !HIDDEN_CLASSES.has(n.cls)).slice(0, MAX_DRAWN);
    const keep = new Set(nodes.map((n) => n.id));
    const lines = [
        'digraph nuke {',
        `  graph [rankdir=TB, nodesep=0.25, ranksep=0.45, pad=0.2];`,
        `  node [shape=box, style="rounded,filled", fontname="sans-serif", fontsize=11, color=${q(GRAPH_INK)}, fontcolor=${q(GRAPH_INK)}, margin="0.12,0.05"];`,
        `  edge [color=${q(GRAPH_EDGE)}, arrowsize=0.6];`,
    ];
    for (const n of nodes) {
        lines.push(`  n${n.id} [id=${q(`n${n.id}`)}, label=${q(`${n.name}\n${n.cls}`)}, fillcolor=${q(nodeFill(n.cls))}${n.disabled ? ', style="rounded,filled,dashed"' : ''}];`);
    }
    for (const n of nodes) {
        n.inputs.forEach((src, k) => {
            if (src !== null && keep.has(src)) lines.push(`  n${src} -> n${n.id}${n.inputs.length > 1 ? ` [label=${q(String(k))}, fontsize=9, fontcolor=${q(GRAPH_EDGE)}]` : ''};`);
        });
    }
    lines.push('}');
    return lines.join('\n');
}

const NukePreview: React.FC<NukePreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const rootRef = useRef<HTMLDivElement>(null);
    const hostRef = useRef<HTMLDivElement>(null);
    const width = useElementWidth(rootRef);
    const narrow = width > 0 && width < NARROW_BREAKPOINT;
    const [text, setText] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [tab, setTab] = useState<Tab>('graph');
    const [scopeIndex, setScopeIndex] = useState(0);
    const [selected, setSelected] = useState<number | null>(null);
    const [drawError, setDrawError] = useState<string | null>(null);
    const [drawing, setDrawing] = useState(false);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        setText(null);
        setError(null);
        setSelected(null);
        setScopeIndex(0);
        void (async () => {
            try {
                const res = await apiFetch(contentUrl, { signal });
                const buf = await res.arrayBuffer();
                if (buf.byteLength > MAX_BYTES) throw new Error(t('preview.nuke.tooLarge'));
                if (!signal.aborted) setText(new TextDecoder('utf-8').decode(buf));
            } catch (e) {
                if (!signal.aborted) setError(e instanceof Error ? e.message : String(e));
            }
        })();
        return () => controller.abort();
    }, [contentUrl, t]);

    const script: NukeScript | null = useMemo(() => {
        if (text === null) return null;
        try {
            return parseNuke(text);
        } catch {
            return null;
        }
    }, [text]);
    const scope: NukeScope | undefined = script?.scopes[Math.min(scopeIndex, (script?.scopes.length ?? 1) - 1)];
    const dot = useMemo(() => (scope ? toDot(scope) : ''), [scope]);

    useEffect(() => {
        if (tab !== 'graph' || !dot) return;
        let cancelled = false;
        setDrawing(true);
        setDrawError(null);
        void (async () => {
            try {
                const { instance } = await import('@viz-js/viz');
                const viz = await instance();
                if (cancelled) return;
                // Graphviz turns attributes into SVG as written; the drawing
                // goes into the app document, so it is sanitised like any SVG.
                const svg = sanitizeSvgElement(viz.renderSVGElement(dot));
                svg.removeAttribute('width');
                svg.removeAttribute('height');
                svg.style.height = 'auto';
                for (const g of svg.querySelectorAll('g.node')) g.setAttribute('cursor', 'pointer');
                const host = hostRef.current;
                if (host) {
                    host.replaceChildren(svg);
                }
            } catch (e) {
                if (!cancelled) setDrawError(e instanceof Error ? e.message : String(e));
            } finally {
                if (!cancelled) setDrawing(false);
            }
        })();
        return () => { cancelled = true; };
    }, [dot, tab]);

    // Picking a node in the drawing. The nodes are SVG shapes made by Graphviz,
    // so the click is read off the host; the Nodes tab is the keyboard route.
    useEffect(() => {
        const host = hostRef.current;
        if (!host || tab !== 'graph') return;
        const onPick = (e: MouseEvent) => {
            const g = e.target instanceof Element ? e.target.closest('g.node') : null;
            const id = g?.id.startsWith('n') ? Number(g.id.slice(1)) : Number.NaN;
            setSelected(Number.isFinite(id) ? id : null);
        };
        host.addEventListener('click', onPick);
        return () => host.removeEventListener('click', onPick);
    }, [tab, drawError, dot]);

    // Mark the picked node in the drawing; the stylesheet keys on the attribute.
    useEffect(() => {
        const host = hostRef.current;
        if (!host || tab !== 'graph') return;
        for (const g of host.querySelectorAll('g.node')) {
            const on = g.id === `n${selected}`;
            for (const shape of g.querySelectorAll('polygon, path')) {
                shape.setAttribute('stroke', on ? 'var(--accent-primary)' : GRAPH_INK);
                shape.setAttribute('stroke-width', on ? '3' : '1');
            }
        }
    }, [selected, dot, tab, drawing]);

    if (error) return <StatusPane tone="error">{error}</StatusPane>;
    if (!script || !scope) return text === null ? <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane> : <StatusPane tone="error">{t('preview.nuke.parseError')}</StatusPane>;

    const node = selected !== null ? scope.nodes[selected] : undefined;
    const nodeName = (id: number | null) => (id === null ? '-' : scope.nodes[id]?.name ?? '?');
    const total = scope.nodes.filter((n) => !HIDDEN_CLASSES.has(n.cls)).length;
    const tabs: { key: Tab; label: string }[] = [
        { key: 'graph', label: t('preview.nuke.graph') },
        { key: 'nodes', label: t('preview.nuke.nodes') },
        { key: 'source', label: t('preview.nuke.source') },
    ];

    const panel = (
        <aside className={`vw-panel vw-panel--wide vw-scroll ${styles.panel}`} aria-label={t('preview.nuke.knobs')}>
            {node ? (
                <>
                    <div className={styles.nodeTitle}>{node.name}</div>
                    <div className={styles.nodeClass}>{node.cls}{node.disabled ? ` (${t('preview.nuke.disabled')})` : ''}</div>
                    {node.inputs.length > 0 && (
                        <div className={`vw-kv ${styles.knobGrid}`}>
                            {node.inputs.map((src, k) => (
                                <React.Fragment key={k}>
                                    <span className="vw-kv-key">{t('preview.nuke.input', { n: k })}</span>
                                    <span className="vw-kv-value">{nodeName(src)}</span>
                                </React.Fragment>
                            ))}
                        </div>
                    )}
                    <div className={`vw-kv ${styles.knobGrid}`}>
                        {node.knobs.filter(([k]) => k !== 'inputs').map(([k, v], i) => (
                            <React.Fragment key={i}>
                                <span className="vw-kv-key">{k}</span>
                                <span className={`vw-kv-value ${styles.knobValue}`}>{v.length > VALUE_CAP ? `${v.slice(0, VALUE_CAP)} ...` : v}</span>
                            </React.Fragment>
                        ))}
                    </div>
                </>
            ) : (
                <div className={styles.hint}>{t('preview.nuke.pickNode')}</div>
            )}
        </aside>
    );

    return (
        <div ref={rootRef} className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">
                    {t('preview.nuke.summary', { nodes: total, version: script.version || '-' })}
                </span>
                <div className="vw-bar-actions">
                    {script.scopes.length > 1 && (
                        <select className="vw-field" value={scopeIndex} aria-label={t('preview.nuke.pickGraph')} onChange={(e) => { setScopeIndex(Number(e.target.value)); setSelected(null); }}>
                            {script.scopes.map((s, i) => <option key={i} value={i}>{s.name}</option>)}
                        </select>
                    )}
                    <ViewModeTabs active={tab} items={tabs} onChange={setTab} />
                </div>
            </div>
            {tab === 'graph' && (
                <div className={`${styles.body} ${narrow ? styles.bodyNarrow : ''}`}>
                    <div className={`vw-scroll ${styles.graphPane}`}>
                        {drawing && <StatusPane tone="loading" overlay>{t('preview.loadingPreview')}</StatusPane>}
                        {drawError ? <div className={styles.drawing}>{drawError}</div> : <div ref={hostRef} className={styles.graphHost} />}
                    </div>
                    {panel}
                </div>
            )}
            {tab === 'nodes' && (
                <div className={`vw-scroll ${styles.listPane}`}>
                    <table className="vw-table">
                        <thead><tr><th>{t('preview.nuke.name')}</th><th>{t('preview.nuke.class')}</th><th>{t('preview.nuke.inputs')}</th></tr></thead>
                        <tbody>
                            {scope.nodes.filter((n) => !HIDDEN_CLASSES.has(n.cls)).slice(0, 4000).map((n) => (
                                <tr key={n.id}>
                                    <td><button type="button" className={styles.linkButton} onClick={() => { setSelected(n.id); setTab('graph'); }}>{n.name}</button></td>
                                    <td>{n.cls}{n.disabled ? ` (${t('preview.nuke.disabled')})` : ''}</td>
                                    <td>{n.inputs.map(nodeName).join(', ')}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    {script.root.length > 0 && (
                        <div className={`vw-kv ${styles.rootGrid}`}>
                            {script.root.map(([k, v], i) => (
                                <React.Fragment key={i}>
                                    <span className="vw-kv-key">{k}</span>
                                    <span className="vw-kv-value">{v.length > VALUE_CAP ? `${v.slice(0, VALUE_CAP)} ...` : v}</span>
                                </React.Fragment>
                            ))}
                        </div>
                    )}
                </div>
            )}
            {tab === 'source' && <pre className={`vw-code vw-code--pane vw-scroll ${styles.source}`}>{text}</pre>}
        </div>
    );
};

export default NukePreview;
