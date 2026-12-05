import React, { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FileText, Globe, LayoutDashboard, Maximize, Minus, Plus } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import ViewModeTabs from '../Common/ViewModeTabs';
import { errorMessage, useParsedFile } from './hobbyData/useParsedFile';
import DocBlocks from './DocBlocks';
import { canvasColor, edgeShape, parseCanvas, type CanvasData, type CanvasNode } from './docMarkup/canvas';
import { safeHref } from './docMarkup/inline';
import { markdownBlocks } from './docMarkup/markdown';
import { usePanZoom } from './docMarkup/usePanZoom';
import styles from './JsonCanvasPreview.module.css';

// Obsidian Canvas (.canvas): the cards and the lines between them where the
// file puts them, with pan and zoom. A text card is read as light Markdown;
// file and link cards show what they point to.

interface JsonCanvasPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

type Tab = 'canvas' | 'source';

const RAW_LIMIT = 400_000;

const NodeCard: React.FC<{ node: CanvasNode; data: CanvasData }> = ({ node, data }) => {
    const { t } = useTranslation();
    const color = canvasColor(node.color);
    const blocks = useMemo(() => (node.type === 'text' ? markdownBlocks(node.text ?? '') : []), [node]);
    const style: React.CSSProperties = { left: node.x - data.minX, top: node.y - data.minY, width: node.w, height: node.h, borderColor: color ?? 'var(--border-strong)' };
    if (node.type === 'group') {
        return (
            <div className={styles.group} style={style}>
                {node.label && <span className={styles.groupLabel}>{node.label}</span>}
            </div>
        );
    }
    const href = node.url ? safeHref(node.url) : null;
    return (
        <div className={styles.card} style={style}>
            {node.type === 'text' && <DocBlocks blocks={blocks} />}
            {node.type === 'file' && (
                <div className={styles.fileCard}>
                    <FileText size={16} aria-hidden="true" />
                    <span className={styles.fileName}>{node.file}{node.subpath ?? ''}</span>
                </div>
            )}
            {node.type === 'link' && (
                <div className={styles.fileCard}>
                    <Globe size={16} aria-hidden="true" />
                    {href ? <a href={href} target="_blank" rel="noopener noreferrer nofollow" className={styles.fileName}>{node.url}</a> : <span className={styles.fileName}>{node.url ?? t('preview.docMarkup.canvas.link')}</span>}
                </div>
            )}
        </div>
    );
};

const CanvasStage: React.FC<{ data: CanvasData }> = ({ data }) => {
    const { t } = useTranslation();
    const size = useMemo(() => ({ w: data.width, h: data.height }), [data.width, data.height]);
    const { stageRef, contentRef, fit, zoomBy, onKeyDown } = usePanZoom(size);
    const byId = useMemo(() => new Map(data.nodes.map((n) => [n.id, n])), [data]);
    const groups = data.nodes.filter((n) => n.type === 'group');
    const cards = data.nodes.filter((n) => n.type !== 'group');
    return (
        <div className={styles.stage} ref={stageRef} tabIndex={0} onKeyDown={onKeyDown} role="application" aria-label={t('preview.docMarkup.canvas.stage')}>
            <div className={styles.content} ref={contentRef} style={{ width: data.width, height: data.height }}>
                {groups.map((n) => <NodeCard key={n.id} node={n} data={data} />)}
                <svg className={styles.edges} width={data.width} height={data.height} aria-hidden="true">
                    <g transform={`translate(${-data.minX} ${-data.minY})`}>
                        {data.edges.map((e) => {
                            const from = byId.get(e.from);
                            const to = byId.get(e.to);
                            if (!from || !to) return null;
                            const shape = edgeShape(e, from, to);
                            return (
                                <g key={e.id} style={{ color: canvasColor(e.color) }}>
                                    <path d={shape.d} className={styles.edgePath} />
                                    {shape.heads.map((h, i) => <polygon key={i} points={h} className={styles.head} />)}
                                    {e.label && <text x={shape.label[0]} y={shape.label[1]} className={styles.edgeLabel} textAnchor="middle">{e.label}</text>}
                                </g>
                            );
                        })}
                    </g>
                </svg>
                {cards.map((n) => <NodeCard key={n.id} node={n} data={data} />)}
            </div>
            <div className={styles.controls}>
                <button type="button" className="ui-icon-button ui-icon-button--framed" onClick={() => zoomBy(1.25)} aria-label={t('preview.docMarkup.zoomIn')} title={t('preview.docMarkup.zoomIn')}><Plus size={16} /></button>
                <button type="button" className="ui-icon-button ui-icon-button--framed" onClick={() => zoomBy(0.8)} aria-label={t('preview.docMarkup.zoomOut')} title={t('preview.docMarkup.zoomOut')}><Minus size={16} /></button>
                <button type="button" className="ui-icon-button ui-icon-button--framed" onClick={fit} aria-label={t('preview.docMarkup.fit')} title={t('preview.docMarkup.fit')}><Maximize size={16} /></button>
            </div>
        </div>
    );
};

const JsonCanvasPreview: React.FC<JsonCanvasPreviewProps> = (props) => {
    const { t } = useTranslation();
    const parse = useCallback((bytes: Uint8Array) => ({ data: parseCanvas(bytes), text: new TextDecoder('utf-8').decode(bytes) }), []);
    const state = useParsedFile(props, parse);
    const [tab, setTab] = useState<Tab>('canvas');
    if (state.status === 'error') return <StatusPane tone="error">{errorMessage(t, state.code, state.message)}</StatusPane>;
    if (state.status !== 'ready') return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    const { data, text } = state.data;
    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <LayoutDashboard size={16} />
                <span className="vw-bar-title">{props.filename}</span>
                <span className="vw-bar-note">{t('preview.docMarkup.canvas.stats', { nodes: data.nodes.length.toLocaleString(), edges: data.edges.length.toLocaleString() })}</span>
                <div className="vw-bar-actions">
                    <ViewModeTabs
                        active={tab}
                        onChange={setTab}
                        items={[
                            { key: 'canvas', label: t('preview.docMarkup.canvas.view') },
                            { key: 'source', label: t('preview.docMarkup.source') },
                        ]}
                    />
                </div>
            </div>
            {tab === 'canvas' ? (
                <CanvasStage data={data} />
            ) : (
                <div className={`vw-scroll ${styles.raw}`}>
                    <pre className={`vw-code ${styles.pre}`}>{text.slice(0, RAW_LIMIT)}</pre>
                </div>
            )}
        </div>
    );
};

export default JsonCanvasPreview;
