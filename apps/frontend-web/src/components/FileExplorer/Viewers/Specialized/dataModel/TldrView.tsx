import React, { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Maximize, ZoomIn, ZoomOut } from 'lucide-react';
import { useStagePanZoom } from '../../../../../hooks/useStagePanZoom';
import {
    geoPath, shapePoints, shapeText, SIZE_LABEL, SIZE_STROKE, SIZE_TEXT, wrapText,
    type PlacedShape, type TlDoc, type TlPage,
} from './tldr';
import { TLDRAW_PAPER, tldrawInk } from './palette';
import styles from './TldrView.module.css';

const MAX_SHAPES = 6000;
const PAD = 48;

type Props = Record<string, unknown>;
const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d);
const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);

function strokeOf(p: Props, scale = 1) {
    const w = (SIZE_STROKE[str(p.size, 'm')] ?? 3.5) * scale;
    const dash = str(p.dash, 'draw');
    return {
        stroke: tldrawInk(str(p.color)),
        strokeWidth: w,
        strokeDasharray: dash === 'dashed' ? `${w * 3} ${w * 2.5}` : dash === 'dotted' ? `1 ${w * 2.2}` : undefined,
        strokeLinecap: 'round' as const,
        strokeLinejoin: 'round' as const,
    };
}

function fillOf(p: Props): { fill: string; fillOpacity?: number } {
    const color = tldrawInk(str(p.color));
    switch (str(p.fill, 'none')) {
        case 'semi': return { fill: color, fillOpacity: 0.12 };
        case 'solid': return { fill: color, fillOpacity: 0.22 };
        case 'pattern': return { fill: color, fillOpacity: 0.16 };
        case 'fill': return { fill: color };
        default: return { fill: 'none' };
    }
}

/** Lines of text at (x, y) with the given alignment; `top` is the top of the first line. */
const TextLines: React.FC<{ lines: string[]; x: number; top: number; size: number; anchor: 'start' | 'middle' | 'end'; color: string }> = ({ lines, x, top, size, anchor, color }) => (
    <text className={styles.label} style={{ fill: color }} x={x} y={top} fontSize={size} textAnchor={anchor}>
        {lines.map((l, i) => <tspan key={i} x={x} dy={i === 0 ? size * 0.95 : size * 1.35}>{l || ' '}</tspan>)}
    </text>
);

const anchorOf = (align: string): 'start' | 'middle' | 'end' => (align.startsWith('start') ? 'start' : align.startsWith('end') ? 'end' : 'middle');

function arrowHead(kind: string, tip: [number, number], angle: number, size: number): { d: string; filled: boolean } | null {
    if (kind === 'none' || !kind) return null;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const at = (x: number, y: number) => `${(tip[0] + c * x - s * y).toFixed(1)},${(tip[1] + s * x + c * y).toFixed(1)}`;
    const k = size * 3.2;
    switch (kind) {
        case 'triangle': return { d: `M${at(0, 0)}L${at(-k, -k * 0.5)}L${at(-k, k * 0.5)}Z`, filled: true };
        case 'inverted': return { d: `M${at(-k, 0)}L${at(0, -k * 0.5)}L${at(0, k * 0.5)}Z`, filled: true };
        case 'diamond': return { d: `M${at(0, 0)}L${at(-k * 0.6, -k * 0.4)}L${at(-k * 1.2, 0)}L${at(-k * 0.6, k * 0.4)}Z`, filled: true };
        case 'square': return { d: `M${at(0, -k * 0.35)}L${at(-k * 0.7, -k * 0.35)}L${at(-k * 0.7, k * 0.35)}L${at(0, k * 0.35)}Z`, filled: true };
        case 'dot': return { d: `M${at(0, 0)}A${k * 0.35},${k * 0.35} 0 1 1 ${at(-k * 0.7, 0)}A${k * 0.35},${k * 0.35} 0 1 1 ${at(0, 0)}Z`, filled: true };
        case 'bar': case 'pipe': return { d: `M${at(0, -k * 0.5)}L${at(0, k * 0.5)}`, filled: false };
        default: return { d: `M${at(-k, -k * 0.55)}L${at(0, 0)}L${at(-k, k * 0.55)}`, filled: false };
    }
}

const ArrowNode: React.FC<{ placed: PlacedShape }> = ({ placed }) => {
    const { shape, arrow } = placed;
    if (!arrow) return null;
    const p = shape.props;
    const st = strokeOf(p, num(p.scale, 1));
    const { a, b, c } = arrow;
    const d = c ? `M${a[0]},${a[1]}Q${c[0]},${c[1]} ${b[0]},${b[1]}` : `M${a[0]},${a[1]}L${b[0]},${b[1]}`;
    const endAngle = Math.atan2(b[1] - (c ?? a)[1], b[0] - (c ?? a)[0]);
    const startAngle = Math.atan2(a[1] - (c ?? b)[1], a[0] - (c ?? b)[0]);
    const headEnd = arrowHead(str(p.arrowheadEnd, 'arrow'), b, endAngle, st.strokeWidth);
    const headStart = arrowHead(str(p.arrowheadStart, 'none'), a, startAngle, st.strokeWidth);
    const text = shapeText(p);
    const mid: [number, number] = c ? [a[0] * 0.25 + c[0] * 0.5 + b[0] * 0.25, a[1] * 0.25 + c[1] * 0.5 + b[1] * 0.25] : [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const size = SIZE_LABEL[str(p.size, 'm')] ?? 22;
    const lines = text ? wrapText(text, size, 200) : [];
    return (
        <g opacity={shape.opacity}>
            <path d={d} fill="none" {...st} />
            {[headStart, headEnd].map((h, i) => h && <path key={i} d={h.d} fill={h.filled ? st.stroke : 'none'} stroke={st.stroke} strokeWidth={st.strokeWidth} strokeLinejoin="round" strokeLinecap="round" />)}
            {lines.length > 0 && <TextLines lines={lines} x={mid[0]} top={mid[1] - (lines.length * size * 1.35) / 2} size={size} anchor="middle" color={tldrawInk(str(p.labelColor, str(p.color)))} />}
        </g>
    );
};

const Label: React.FC<{ p: Props; w: number; h: number; size: number }> = ({ p, w, h, size }) => {
    const text = shapeText(p);
    if (!text) return null;
    const pad = 16;
    const lines = wrapText(text, size, Math.max(20, w - pad * 2));
    const th = lines.length * size * 1.35;
    const anchor = anchorOf(str(p.align, 'middle'));
    const v = str(p.verticalAlign, 'middle');
    const top = v === 'start' ? pad : v === 'end' ? h - pad - th : (h - th) / 2;
    const x = anchor === 'start' ? pad : anchor === 'end' ? w - pad : w / 2;
    return <TextLines lines={lines} x={x} top={top} size={size} anchor={anchor} color={tldrawInk(str(p.labelColor))} />;
};

const ShapeNode: React.FC<{ placed: PlacedShape; doc: TlDoc }> = ({ placed, doc }) => {
    const { shape, m, w, h } = placed;
    const p = shape.props;
    const transform = `matrix(${m.join(' ')})`;
    switch (shape.type) {
        case 'arrow': return <ArrowNode placed={placed} />;
        case 'group': return null;
        case 'geo': {
            const g = geoPath(str(p.geo, 'rectangle'), w, h);
            const st = strokeOf(p, num(p.scale, 1));
            return (
                <g transform={transform} opacity={shape.opacity}>
                    {str(p.fill, 'none') !== 'none' && <path d={g.d} fill={TLDRAW_PAPER} />}
                    <path d={g.d} {...fillOf(p)} {...st} />
                    {g.lines.map((d, i) => <path key={i} d={d} fill="none" {...st} />)}
                    <Label p={p} w={w} h={h} size={(SIZE_LABEL[str(p.size, 'm')] ?? 22) * num(p.scale, 1)} />
                </g>
            );
        }
        case 'note': {
            const color = tldrawInk(str(p.color), 'note');
            return (
                <g transform={transform} opacity={shape.opacity}>
                    <rect width={w} height={h} fill={TLDRAW_PAPER} />
                    <rect width={w} height={h} fill={color} fillOpacity={0.55} />
                    <Label p={{ ...p, align: str(p.align, 'middle') }} w={w} h={h} size={(SIZE_LABEL[str(p.size, 'm')] ?? 22) * num(p.scale, 1)} />
                </g>
            );
        }
        case 'text': {
            const size = (SIZE_TEXT[str(p.size, 'm')] ?? 24) * num(p.scale, 1);
            const anchor = anchorOf(str(p.textAlign, 'start'));
            const lines = shapeText(p).split('\n');
            const x = anchor === 'start' ? 0 : anchor === 'end' ? w : w / 2;
            return (
                <g transform={transform} opacity={shape.opacity}>
                    <TextLines lines={lines} x={x} top={0} size={size} anchor={anchor} color={tldrawInk(str(p.color))} />
                </g>
            );
        }
        case 'frame':
            return (
                <g transform={transform} opacity={shape.opacity}>
                    <rect width={w} height={h} fill="none" stroke={tldrawInk('', 'muted')} strokeWidth={2} />
                    <TextLines lines={[str(p.name)]} x={0} top={-26} size={16} anchor="start" color={tldrawInk('', 'muted')} />
                </g>
            );
        case 'draw': case 'highlight': case 'line': {
            const segs = shapePoints(shape);
            const highlight = shape.type === 'highlight';
            const st = strokeOf(p, (highlight ? 5 : 1) * num(p.scale, 1));
            const d = segs.map(s => (s.length ? `M${s.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join('L')}${p.isClosed === true ? 'Z' : ''}` : '')).join('');
            return (
                <g transform={transform} opacity={shape.opacity * (highlight ? 0.4 : 1)}>
                    <path d={d} {...(shape.type === 'draw' ? fillOf(p) : { fill: 'none' })} {...st} />
                </g>
            );
        }
        case 'image': {
            const asset = doc.assets.get(str(p.assetId));
            if (asset?.src.startsWith('data:image/')) return <g transform={transform} opacity={shape.opacity}><image href={asset.src} width={w} height={h} preserveAspectRatio="none" /></g>;
            return (
                <g transform={transform} opacity={shape.opacity}>
                    <rect width={w} height={h} fill="none" stroke={tldrawInk('', 'muted')} strokeWidth={2} strokeDasharray="8 6" />
                    <TextLines lines={[asset?.name || 'image']} x={w / 2} top={h / 2 - 10} size={16} anchor="middle" color={tldrawInk('', 'muted')} />
                </g>
            );
        }
        default: {
            const label = str(p.url) || str(p.name) || shape.type;
            return (
                <g transform={transform} opacity={shape.opacity}>
                    <rect width={w} height={h} fill="none" stroke={tldrawInk('', 'muted')} strokeWidth={2} strokeDasharray="8 6" />
                    <TextLines lines={[label.length > 60 ? `${label.slice(0, 59)}…` : label]} x={w / 2} top={h / 2 - 10} size={16} anchor="middle" color={tldrawInk('', 'muted')} />
                </g>
            );
        }
    }
};

const PageDrawing: React.FC<{ page: TlPage; doc: TlDoc }> = ({ page, doc }) => {
    const { t } = useTranslation();
    const b = page.bounds;
    const width = Math.ceil(b.w + PAD * 2);
    const height = Math.ceil(b.h + PAD * 2);
    const { stageRef, contentRef, fit, zoomBy } = useStagePanZoom({ contentSize: { width, height }, maxZoom: 8 });
    const shapes = useMemo(() => page.shapes.slice(0, MAX_SHAPES), [page]);
    return (
        <div className={styles.body}>
            <div ref={stageRef} className={`vw-stage vw-stage--grab vw-stage--gesture ${styles.stage}`}>
                <div ref={contentRef} className={styles.content} data-theme="light">
                    <svg className={`vw-paper ${styles.paper}`} width={width} height={height} viewBox={`${b.x - PAD} ${b.y - PAD} ${width} ${height}`} role="img" aria-label={t('preview.dataModel.tldr.pageLabel', { name: page.name })}>
                        {shapes.map(s => <ShapeNode key={s.shape.id} placed={s} doc={doc} />)}
                    </svg>
                </div>
            </div>
            <div className={`vw-plate vw-plate--bottom ${styles.controls}`}>
                <button type="button" onClick={() => zoomBy(1.2)} className="vw-media-btn" aria-label={t('preview.zoomIn')} title={t('preview.zoomIn')}><ZoomIn size={18} /></button>
                <button type="button" onClick={() => zoomBy(1 / 1.2)} className="vw-media-btn" aria-label={t('preview.zoomOut')} title={t('preview.zoomOut')}><ZoomOut size={18} /></button>
                <button type="button" onClick={() => fit()} className="vw-media-btn" aria-label={t('preview.fitToScreen')} title={t('preview.fitToScreen')}><Maximize size={18} /></button>
            </div>
            {page.shapes.length > MAX_SHAPES && <div className={styles.note}>{t('preview.dataModel.tldr.cut', { n: MAX_SHAPES.toLocaleString(), total: page.shapes.length.toLocaleString() })}</div>}
        </div>
    );
};

const TldrView: React.FC<{ doc: TlDoc }> = ({ doc }) => {
    const { t } = useTranslation();
    const [index, setIndex] = useState(0);
    const selectId = useId();
    const page = doc.pages[Math.min(index, doc.pages.length - 1)];
    return (
        <>
            {doc.pages.length > 1 && (
                <div className={styles.pages}>
                    <label htmlFor={selectId}>{t('preview.dataModel.tldr.page')}</label>
                    <select id={selectId} className="vw-field" value={index} onChange={e => setIndex(Number(e.target.value))}>
                        {doc.pages.map((p, i) => <option key={p.id} value={i}>{p.name} ({p.shapes.length})</option>)}
                    </select>
                </div>
            )}
            <PageDrawing key={page.id} page={page} doc={doc} />
        </>
    );
};

export default TldrView;
