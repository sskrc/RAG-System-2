import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight, FileText, Maximize, Minus, Plus } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { PAPER } from '../Common/viewerPalette';
import { errorMessage, useParsedFile } from './hobbyData/useParsedFile';
import { usePanZoom } from './docMarkup/usePanZoom';
import { readXps, type XpsNode, type XpsPage } from './docMarkup/xps';
import styles from './XpsPreview.module.css';

// XPS / OpenXPS documents: each fixed page drawn as SVG (paths, text runs and
// pictures) on white paper, one page at a time with pan and zoom.

interface XpsPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

/** Draws one page's scene; clip paths get ids unique to the page. */
function renderNodes(nodes: XpsNode[], ids: { n: number }, clips: React.ReactNode[], keyPrefix: string): React.ReactNode[] {
    return nodes.map((node, i) => {
        const key = `${keyPrefix}${i}`;
        let clipAttr: string | undefined;
        if (node.clip) {
            const id = `xps-clip-${ids.n++}`;
            clips.push(<clipPath id={id} key={id}><path d={node.clip} /></clipPath>);
            clipAttr = `url(#${id})`;
        }
        if (node.k === 'g') {
            return <g key={key} transform={node.transform} clipPath={clipAttr} opacity={node.opacity}>{renderNodes(node.children, ids, clips, `${key}.`)}</g>;
        }
        if (node.k === 'text') {
            return (
                <text
                    key={key}
                    x={node.xs ? node.xs.join(' ') : node.x}
                    y={node.y}
                    fontSize={node.size}
                    fontFamily={node.family}
                    fontWeight={node.bold ? 'bold' : undefined}
                    fontStyle={node.italic ? 'italic' : undefined}
                    fill={node.fill?.colour ?? PAPER.ink}
                    fillOpacity={node.fill?.opacity}
                    transform={node.transform}
                    clipPath={clipAttr}
                    opacity={node.opacity}
                    xmlSpace="preserve"
                >
                    {node.content}
                </text>
            );
        }
        if (node.image) {
            const id = `xps-clip-${ids.n++}`;
            clips.push(<clipPath id={id} key={id}><path d={node.d} clipRule={node.rule} /></clipPath>);
            return (
                <g key={key} transform={node.transform} clipPath={clipAttr} opacity={node.opacity}>
                    <g clipPath={`url(#${id})`}>
                        <image href={node.image.href} x={node.image.x} y={node.image.y} width={node.image.w} height={node.image.h} preserveAspectRatio="none" />
                    </g>
                </g>
            );
        }
        return (
            <path
                key={key}
                d={node.d}
                fillRule={node.rule}
                fill={node.fill?.colour ?? 'none'}
                fillOpacity={node.fill?.opacity}
                stroke={node.stroke?.colour}
                strokeOpacity={node.stroke?.opacity}
                strokeWidth={node.stroke ? node.strokeWidth : undefined}
                transform={node.transform}
                clipPath={clipAttr}
                opacity={node.opacity}
            />
        );
    });
}

const PageStage: React.FC<{ page: XpsPage }> = ({ page }) => {
    const { t } = useTranslation();
    const size = useMemo(() => ({ w: page.width, h: page.height }), [page.width, page.height]);
    const { stageRef, contentRef, fit, zoomBy, onKeyDown } = usePanZoom(size);
    const { body, clips } = useMemo(() => {
        const clipList: React.ReactNode[] = [];
        return { body: renderNodes(page.nodes, { n: 0 }, clipList, ''), clips: clipList };
    }, [page]);
    return (
        <div className={styles.stage} ref={stageRef} tabIndex={0} onKeyDown={onKeyDown} role="application" aria-label={t('preview.docMarkup.xps.stage')}>
            <div className={styles.content} ref={contentRef} style={{ width: page.width, height: page.height }}>
                <svg width={page.width} height={page.height} viewBox={`0 0 ${page.width} ${page.height}`} className={styles.page}>
                    <defs>{clips}</defs>
                    <rect width={page.width} height={page.height} fill={PAPER.bg} />
                    {body}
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

const XpsPreview: React.FC<XpsPreviewProps> = (props) => {
    const { t } = useTranslation();
    const parse = useCallback((bytes: Uint8Array) => readXps(bytes), []);
    const state = useParsedFile(props, parse);
    const [index, setIndex] = useState(0);
    const doc = state.status === 'ready' ? state.data : null;
    // Fonts the package embeds, registered for the page's text and removed with the document.
    useEffect(() => {
        if (!doc || doc.fonts.length === 0 || typeof FontFace === 'undefined') return undefined;
        const faces = doc.fonts.map((f) => new FontFace(f.family, f.data.slice().buffer));
        for (const face of faces) {
            document.fonts.add(face);
            face.load().catch(() => undefined);
        }
        return () => { for (const face of faces) document.fonts.delete(face); };
    }, [doc]);
    const current = Math.min(index, (doc?.pageCount ?? 1) - 1);
    const page = useMemo(() => {
        if (!doc) return null;
        try {
            return { page: doc.page(current), error: '' };
        } catch (e) {
            return { page: null, error: e instanceof Error ? e.message : String(e) };
        }
    }, [doc, current]);

    if (state.status === 'error') return <StatusPane tone="error">{errorMessage(t, state.code, state.message)}</StatusPane>;
    if (!doc || !page) return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;

    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <FileText size={16} />
                <span className="vw-bar-title">{props.filename}</span>
                <div className="vw-bar-actions">
                    <button type="button" className="ui-icon-button" disabled={current <= 0} onClick={() => setIndex(current - 1)} aria-label={t('preview.docMarkup.xps.prev')} title={t('preview.docMarkup.xps.prev')}><ChevronLeft size={16} /></button>
                    <span className="vw-bar-note">{t('preview.docMarkup.xps.pageOf', { n: current + 1, total: doc.pageCount })}</span>
                    <button type="button" className="ui-icon-button" disabled={current >= doc.pageCount - 1} onClick={() => setIndex(current + 1)} aria-label={t('preview.docMarkup.xps.next')} title={t('preview.docMarkup.xps.next')}><ChevronRight size={16} /></button>
                </div>
            </div>
            {page.page ? <PageStage key={current} page={page.page} /> : <StatusPane tone="error">{errorMessage(t, page.error, page.error)}</StatusPane>}
        </div>
    );
};

export default XpsPreview;
