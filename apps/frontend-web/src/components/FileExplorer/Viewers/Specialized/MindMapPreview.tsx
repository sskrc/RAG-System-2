import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ListTree, Maximize, Minus, Network, Plus, Rss } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import ViewModeTabs from '../Common/ViewModeTabs';
import { errorMessage, useParsedFile } from './hobbyData/useParsedFile';
import { safeHref } from './docMarkup/inline';
import { parseMindMap, type MindNode } from './docMarkup/mindmap';
import { layoutMindMap } from './docMarkup/mindmapLayout';
import { usePanZoom } from './docMarkup/usePanZoom';
import styles from './MindMapPreview.module.css';

// Outlines and mind maps (OPML, FreeMind, XMind, SimpleMind, MindManager):
// a map from the centre out, the same tree as an outline, and for an RSS
// subscription list a table of its feeds.

interface MindMapPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

type Tab = 'map' | 'outline' | 'feeds';

const BRANCH_CLASSES = [styles.b0, styles.b1, styles.b2, styles.b3, styles.b4, styles.b5];
const branchClass = (i: number): string => (i === 0 ? styles.centre : BRANCH_CLASSES[(i - 1) % BRANCH_CLASSES.length]);

const MapStage: React.FC<{ root: MindNode }> = ({ root }) => {
    const { t } = useTranslation();
    const layout = useMemo(() => layoutMindMap(root), [root]);
    const size = useMemo(() => ({ w: layout.width, h: layout.height }), [layout]);
    const { stageRef, contentRef, fit, zoomBy, onKeyDown } = usePanZoom(size);
    return (
        <div className={styles.stage} ref={stageRef} tabIndex={0} onKeyDown={onKeyDown} role="application" aria-label={t('preview.docMarkup.mind.stage')}>
            <div className={styles.content} ref={contentRef} style={{ width: layout.width, height: layout.height }}>
                <svg width={layout.width} height={layout.height} className={styles.svg}>
                    {layout.links.map((l, i) => <path key={i} d={l.d} className={`${styles.link} ${branchClass(l.branch)}`} />)}
                    {layout.boxes.map((b, i) => (
                        <g key={i} transform={`translate(${b.x} ${b.y})`} className={`${styles.box} ${branchClass(b.branch)} ${b.depth === 0 ? styles.rootBox : ''}`}>
                            <title>{b.node.text}</title>
                            <rect width={b.w} height={b.h} rx={6} className={styles.rect} />
                            <text x={b.w / 2} y={b.h / 2} className={styles.label} textAnchor="middle" dominantBaseline="central">{b.label}</text>
                        </g>
                    ))}
                </svg>
            </div>
            <div className={styles.controls}>
                <button type="button" className="ui-icon-button ui-icon-button--framed" onClick={() => zoomBy(1.25)} aria-label={t('preview.docMarkup.zoomIn')} title={t('preview.docMarkup.zoomIn')}><Plus size={16} /></button>
                <button type="button" className="ui-icon-button ui-icon-button--framed" onClick={() => zoomBy(0.8)} aria-label={t('preview.docMarkup.zoomOut')} title={t('preview.docMarkup.zoomOut')}><Minus size={16} /></button>
                <button type="button" className="ui-icon-button ui-icon-button--framed" onClick={fit} aria-label={t('preview.docMarkup.fit')} title={t('preview.docMarkup.fit')}><Maximize size={16} /></button>
            </div>
        </div>
    );
};

const Links: React.FC<{ node: MindNode }> = ({ node }) => {
    const url = node.url ? safeHref(node.url) : null;
    const feed = node.feed ? safeHref(node.feed) : null;
    return (
        <>
            {url && <a className={styles.nodeLink} href={url} target="_blank" rel="noopener noreferrer nofollow">{url}</a>}
            {feed && <a className={styles.nodeLink} href={feed} target="_blank" rel="noopener noreferrer nofollow">{feed}</a>}
        </>
    );
};

const OutlineItem: React.FC<{ node: MindNode; depth: number }> = ({ node, depth }) => {
    const body = (
        <span className={styles.itemText}>
            {node.text || '…'}
            <Links node={node} />
            {node.note && <span className={styles.itemNote}>{node.note}</span>}
        </span>
    );
    if (node.children.length === 0) return <li className={styles.leaf}>{body}</li>;
    return (
        <li>
            <details open={depth < 2}>
                <summary className={styles.summary}>{body}<span className={styles.count}>{node.children.length}</span></summary>
                <ul className={styles.tree}>
                    {node.children.map((c, i) => <OutlineItem key={i} node={c} depth={depth + 1} />)}
                </ul>
            </details>
        </li>
    );
};

/** Every outline that names a feed, with the group it sits in. */
function feedRows(root: MindNode): { group: string; node: MindNode }[] {
    const out: { group: string; node: MindNode }[] = [];
    const walk = (n: MindNode, group: string) => {
        if (n.feed) out.push({ group, node: n });
        for (const c of n.children) walk(c, n.feed ? group : n.text || group);
    };
    walk(root, '');
    return out;
}

const MindMapPreview: React.FC<MindMapPreviewProps> = (props) => {
    const { t } = useTranslation();
    const state = useParsedFile(props, parseMindMap);
    const [tab, setTab] = useState<Tab | null>(null);
    const [sheetIndex, setSheetIndex] = useState(0);
    const data = state.status === 'ready' ? state.data : null;
    const sheet = data ? data.sheets[Math.min(sheetIndex, data.sheets.length - 1)] : null;
    const feeds = useMemo(() => (sheet ? feedRows(sheet.root) : []), [sheet]);
    if (state.status === 'error') return <StatusPane tone="error">{errorMessage(t, state.code, state.message)}</StatusPane>;
    if (!data || !sheet) return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;

    const isFeedList = feeds.length > 0;
    const active: Tab = tab ?? (isFeedList ? 'feeds' : 'map');
    const items: { key: Tab; label: string }[] = [
        ...(isFeedList ? [{ key: 'feeds' as const, label: t('preview.docMarkup.mind.feeds') }] : []),
        { key: 'map', label: t('preview.docMarkup.mind.map') },
        { key: 'outline', label: t('preview.docMarkup.mind.outline') },
    ];

    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                {isFeedList ? <Rss size={16} /> : <Network size={16} />}
                <span className="vw-bar-title">{props.filename}</span>
                <span className="vw-bar-note">{t('preview.docMarkup.mind.nodes', { n: data.count.toLocaleString() })}</span>
                <div className="vw-bar-actions">
                    {data.sheets.length > 1 && (
                        <select className="vw-field" value={sheetIndex} onChange={(e) => setSheetIndex(Number(e.target.value))} aria-label={t('preview.docMarkup.mind.sheet')}>
                            {data.sheets.map((s, i) => <option key={i} value={i}>{s.title || t('preview.docMarkup.mind.sheetN', { n: i + 1 })}</option>)}
                        </select>
                    )}
                    <ViewModeTabs active={active} onChange={setTab} items={items} />
                </div>
            </div>
            {active === 'map' && <MapStage root={sheet.root} />}
            {active === 'outline' && (
                <div className={`vw-scroll ${styles.outline}`}>
                    <h3 className={styles.rootTitle}><ListTree size={16} aria-hidden="true" /> {sheet.root.text || sheet.title}</h3>
                    <ul className={styles.tree}>
                        {sheet.root.children.map((c, i) => <OutlineItem key={i} node={c} depth={0} />)}
                    </ul>
                </div>
            )}
            {active === 'feeds' && (
                <div className={`vw-scroll ${styles.outline}`}>
                    <table className="vw-table">
                        <thead>
                            <tr>
                                <th>{t('preview.docMarkup.mind.title')}</th>
                                <th>{t('preview.docMarkup.mind.group')}</th>
                                <th>{t('preview.docMarkup.mind.feedUrl')}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {feeds.slice(0, 2000).map(({ group, node }, i) => (
                                <tr key={i}>
                                    <td>{node.url && safeHref(node.url) ? <a href={safeHref(node.url) ?? undefined} target="_blank" rel="noopener noreferrer nofollow">{node.text}</a> : node.text}</td>
                                    <td>{group}</td>
                                    <td className={styles.feedUrl}>{node.feed}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
};

export default MindMapPreview;
