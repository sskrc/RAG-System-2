import React, { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Maximize2, Minus, Plus, Shapes } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import ViewModeTabs from '../Common/ViewModeTabs';
import RawText from './hobbyData/RawText';
import { errorMessage, useParsedFile } from './hobbyData/useParsedFile';
import { parseDiagramFile, type ParsedDiagram } from './graphDiagram/parseDiagram';
import { INK, PAPER } from './graphDiagram/palette';
import { sceneBounds, type SceneItem } from './graphDiagram/scene';
import styles from './DiagramPreview.module.css';

// Diagram files drawn as SVG: GNOME Dia, WaveDrom timing diagrams and Ditaa
// ASCII art. The readers all produce one scene (graphDiagram/scene.ts).

interface DiagramPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

type Tab = 'diagram' | 'raw';

const PAD = 16;
/** Multiples of the width that fits the pane; the default is the fit. */
const ZOOMS = [0.5, 0.75, 1, 1.5, 2, 3, 4];
const FIT = 2;

const paint = (it: { fill?: string; stroke?: string; sw?: number; dash?: string }) => ({
    fill: it.fill ?? 'none',
    stroke: it.stroke ?? INK,
    strokeWidth: it.sw ?? 1,
    strokeDasharray: it.dash,
});

const SceneItemView: React.FC<{ item: SceneItem }> = ({ item }) => {
    if (item.k === 'rect') return <rect x={item.x} y={item.y} width={item.w} height={item.h} rx={item.r} {...paint(item)} />;
    if (item.k === 'ellipse') return <ellipse cx={item.cx} cy={item.cy} rx={item.rx} ry={item.ry} {...paint(item)} />;
    if (item.k === 'poly') {
        const pts = item.pts.map(([x, y]) => `${x},${y}`).join(' ');
        return item.closed ? <polygon points={pts} strokeLinejoin="round" {...paint(item)} /> : <polyline points={pts} strokeLinejoin="round" {...paint({ ...item, fill: 'none' })} />;
    }
    return (
        <text
            x={item.x}
            y={item.y}
            fontSize={item.size}
            textAnchor={item.anchor ?? 'start'}
            fill={item.fill ?? INK}
            fontWeight={item.bold ? 700 : undefined}
            fontStyle={item.italic ? 'italic' : undefined}
            fontFamily={item.mono ? 'monospace' : 'sans-serif'}
            transform={item.rot ? `rotate(${item.rot} ${item.x} ${item.y})` : undefined}
            xmlSpace="preserve"
        >
            {item.text}
        </text>
    );
};

const DiagramView: React.FC<{ filename: string; parsed: ParsedDiagram }> = ({ filename, parsed }) => {
    const { t } = useTranslation();
    const [tab, setTab] = useState<Tab>('diagram');
    const [zoom, setZoom] = useState(FIT);
    const { scene } = parsed;
    const bounds = useMemo(() => sceneBounds(scene.items), [scene]);
    const decode = useCallback(() => parsed.text, [parsed]);

    const step = (d: number) => setZoom(z => Math.max(0, Math.min(ZOOMS.length - 1, z + d)));
    const view = bounds
        ? { x: bounds.x0 - PAD, y: bounds.y0 - PAD, w: bounds.x1 - bounds.x0 + PAD * 2, h: bounds.y1 - bounds.y0 + PAD * 2 }
        : null;

    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <Shapes size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{t(`preview.graphDiagram.diagram.kind.${parsed.kind}`)}</span>
                <div className="vw-bar-actions">
                    {tab === 'diagram' && (
                        <>
                            <button type="button" className="ui-tab-btn" onClick={() => step(1)} aria-label={t('preview.zoomIn')} title={t('preview.zoomIn')}><Plus size={13} /></button>
                            <button type="button" className="ui-tab-btn" onClick={() => step(-1)} aria-label={t('preview.zoomOut')} title={t('preview.zoomOut')}><Minus size={13} /></button>
                            <button type="button" className="ui-tab-btn" onClick={() => setZoom(FIT)} aria-label={t('preview.fitToScreen')} title={t('preview.fitToScreen')}><Maximize2 size={13} /></button>
                        </>
                    )}
                    <ViewModeTabs
                        active={tab}
                        onChange={setTab}
                        items={[
                            { key: 'diagram', label: t('preview.graphDiagram.diagram.tabDiagram') },
                            { key: 'raw', label: t('preview.graphDiagram.raw') },
                        ]}
                    />
                </div>
            </div>
            {scene.skipped > 0 && <div className="vw-note vw-note--ruled">{t('preview.graphDiagram.diagram.skipped', { n: scene.skipped.toLocaleString() })}</div>}
            {tab === 'raw' && <RawText decode={decode} />}
            {tab === 'diagram' && !view && <StatusPane tone="info">{t('preview.graphDiagram.diagram.empty')}</StatusPane>}
            {tab === 'diagram' && view && (
                <div className={`vw-scroll ${styles.scroll}`}>
                    <svg
                        className={styles.svg}
                        viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
                        style={{ width: `${ZOOMS[zoom] * 100}%` }}
                        role="img"
                        aria-label={filename}
                    >
                        <rect x={view.x} y={view.y} width={view.w} height={view.h} fill={PAPER} />
                        {scene.items.map((item, i) => <SceneItemView key={i} item={item} />)}
                    </svg>
                </div>
            )}
        </div>
    );
};

const DiagramPreview: React.FC<DiagramPreviewProps> = (props) => {
    const { t } = useTranslation();
    const state = useParsedFile<ParsedDiagram>(props, parseDiagramFile);
    if (state.status === 'error') return <StatusPane tone="error">{errorMessage(t, state.code, state.message)}</StatusPane>;
    if (state.status !== 'ready') return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    return <DiagramView filename={props.filename} parsed={state.data} />;
};

export default DiagramPreview;
