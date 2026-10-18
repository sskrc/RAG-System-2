import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Minus, Plus } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';
import { STAGE } from '../Common/viewerPalette';
import { useCanvasViewport, type Viewport2D } from '../Common/useCanvasViewport';
import { walkDxfEntities } from './dxfWalk';
import styles from './DxfPreview.module.css';

// 2D DXF viewer: dxf-parser + a small canvas renderer supporting the common
// entity types (LINE, LWPOLYLINE, POLYLINE, CIRCLE, ARC, ELLIPSE, SPLINE,
// TEXT/MTEXT, POINT, INSERT with block transforms). The view is the shared
// `useCanvasViewport` (drag, wheel, pinch, double click to fit).

interface DxfPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    compact?: boolean;
}

interface DxfPoint { x: number; y: number }

interface DxfEntity {
    type: string;
    vertices?: Array<DxfPoint & { bulge?: number }>;
    position?: DxfPoint;
    center?: DxfPoint;
    radius?: number;
    startAngle?: number;
    endAngle?: number;
    majorAxisEndPoint?: DxfPoint;
    axisRatio?: number;
    controlPoints?: DxfPoint[];
    text?: string;
    height?: number;
    startPoint?: DxfPoint;
    endPoint?: DxfPoint;
    name?: string;
    xScale?: number;
    yScale?: number;
    rotation?: number;
    color?: number;
    layer?: string;
    shape?: boolean;
    closed?: boolean;
}

interface DxfBlock { entities?: DxfEntity[]; position?: DxfPoint }

interface DxfDocument {
    entities: DxfEntity[];
    blocks?: Record<string, DxfBlock>;
    tables?: { layer?: { layers?: Record<string, { color?: number; visible?: boolean }> } };
}

const DxfPreview: React.FC<DxfPreviewProps> = ({ fileUuid, filename, shareToken, compact = false }) => {
    const { t } = useTranslation();
    const dxfRef = useRef<DxfDocument | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [entityCount, setEntityCount] = useState(0);
    const [truncated, setTruncated] = useState(false);

    const draw = useCallback((ctx: CanvasRenderingContext2D, view: Viewport2D) => {
        // The sheet the drawing is laid on. It is the shared stage ground, not
        // a theme surface: a DXF is judged against a constant, and the plates
        // that float on the canvas are light-on-dark in every theme because of
        // it. A `ctx.fillStyle` cannot read a custom property, which is why
        // `viewerPalette` carries the same value as `--media-ground` in JS.
        ctx.fillStyle = STAGE.ground;
        ctx.fillRect(0, 0, view.w, view.h);
        const dxf = dxfRef.current;
        if (!dxf) return;
        // World → screen: translate, scale, flip Y (the view is y-up)
        const { k: scale, dpr } = view;
        ctx.setTransform(scale * dpr, 0, 0, -scale * dpr, view.ox * dpr, view.oy * dpr);

        const layers = dxf.tables?.layer?.layers || {};

        // Entity colours are DXF ACI numbers, i.e. drawing data, and are used
        // exactly as the file states them. The fallback is the one exception
        // worth spelling out: ACI 0 (BYBLOCK) and 7 (white/black) do not name a
        // colour at all, they mean "contrast with the paper", so this single
        // value is the one drawing colour that legitimately follows the ground.
        // The ground is `STAGE.ground` above, which is fixed in every theme, so
        // its contrast is fixed too - a light ink, written out here because
        // there is no JS-reachable constant for "ink on the stage" the way
        // there is for the stage itself.
        const entityColor = (entity: DxfEntity): string => {
            const layer = entity.layer ? layers[entity.layer] : undefined;
            const raw = entity.color ?? layer?.color;
            if (typeof raw === 'number' && raw > 0) {
                return `#${raw.toString(16).padStart(6, '0')}`;
            }
            return STAGE.ink;
        };

        const drawPolyline = (vertices: Array<DxfPoint & { bulge?: number }>, closed: boolean | undefined) => {
            if (!vertices || vertices.length === 0) return;
            ctx.beginPath();
            ctx.moveTo(vertices[0].x, vertices[0].y);
            for (let i = 1; i < vertices.length; i++) {
                const prev = vertices[i - 1];
                const current = vertices[i];
                const bulge = prev.bulge || 0;
                if (bulge !== 0) {
                    // Bulge arc: 4*atan(bulge) is the included angle
                    const angle = 4 * Math.atan(bulge);
                    const distance = Math.hypot(current.x - prev.x, current.y - prev.y);
                    const radius = distance / (2 * Math.sin(angle / 2));
                    const midAngle = Math.atan2(current.y - prev.y, current.x - prev.x) + (Math.PI / 2 - angle / 2);
                    const cx = prev.x + radius * Math.cos(midAngle);
                    const cy = prev.y + radius * Math.sin(midAngle);
                    const start = Math.atan2(prev.y - cy, prev.x - cx);
                    const end = Math.atan2(current.y - cy, current.x - cx);
                    ctx.arc(cx, cy, Math.abs(radius), start, end, bulge < 0);
                } else {
                    ctx.lineTo(current.x, current.y);
                }
            }
            if (closed) ctx.closePath();
            ctx.stroke();
        };

        const drawEntity = (entity: DxfEntity) => {
            ctx.strokeStyle = entityColor(entity);
            ctx.lineWidth = 1 / scale;

            switch (entity.type) {
                case 'LINE': {
                    const [start, end] = entity.vertices || [];
                    if (start && end) {
                        ctx.beginPath();
                        ctx.moveTo(start.x, start.y);
                        ctx.lineTo(end.x, end.y);
                        ctx.stroke();
                    }
                    break;
                }
                case 'LWPOLYLINE':
                case 'POLYLINE':
                    drawPolyline(entity.vertices || [], entity.shape || entity.closed);
                    break;
                case 'CIRCLE': {
                    if (entity.center && entity.radius) {
                        ctx.beginPath();
                        ctx.arc(entity.center.x, entity.center.y, entity.radius, 0, Math.PI * 2);
                        ctx.stroke();
                    }
                    break;
                }
                case 'ARC': {
                    if (entity.center && entity.radius != null) {
                        const start = ((entity.startAngle || 0));
                        const end = ((entity.endAngle || 0));
                        ctx.beginPath();
                        ctx.arc(entity.center.x, entity.center.y, entity.radius, start, end);
                        ctx.stroke();
                    }
                    break;
                }
                case 'ELLIPSE': {
                    if (entity.center && entity.majorAxisEndPoint) {
                        const rx = Math.hypot(entity.majorAxisEndPoint.x, entity.majorAxisEndPoint.y);
                        const ry = rx * (entity.axisRatio || 1);
                        const rotation = Math.atan2(entity.majorAxisEndPoint.y, entity.majorAxisEndPoint.x);
                        ctx.beginPath();
                        ctx.ellipse(entity.center.x, entity.center.y, rx, ry, rotation, entity.startAngle || 0, entity.endAngle || Math.PI * 2);
                        ctx.stroke();
                    }
                    break;
                }
                case 'SPLINE': {
                    const points = entity.controlPoints || [];
                    if (points.length > 1) {
                        ctx.beginPath();
                        ctx.moveTo(points[0].x, points[0].y);
                        for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
                        ctx.stroke();
                    }
                    break;
                }
                case 'POINT': {
                    if (entity.position) {
                        ctx.beginPath();
                        ctx.arc(entity.position.x, entity.position.y, 2 / scale, 0, Math.PI * 2);
                        ctx.fillStyle = entityColor(entity);
                        ctx.fill();
                    }
                    break;
                }
                case 'TEXT':
                case 'MTEXT': {
                    const position = entity.startPoint || entity.position;
                    const text = (entity.text || '').replace(/\\[A-Za-z][^;]*;/g, '').replace(/[{}]/g, '');
                    if (position && text) {
                        ctx.save();
                        ctx.translate(position.x, position.y);
                        ctx.scale(1, -1); // Undo the global Y flip for glyphs
                        ctx.fillStyle = entityColor(entity);
                        ctx.font = `${entity.height || 12}px sans-serif`;
                        ctx.fillText(text, 0, 0);
                        ctx.restore();
                    }
                    break;
                }
                default:
                    break;
            }
        };

        // INSERT goes through the walker, which owns the limits on block
        // expansion (dxfWalk.ts); this side only places the block.
        const drawInsert = (entity: DxfEntity, block: DxfBlock, expand: () => void) => {
            if (!entity.position) return;
            ctx.save();
            ctx.translate(entity.position.x, entity.position.y);
            ctx.rotate(((entity.rotation || 0) * Math.PI) / 180);
            ctx.scale(entity.xScale || 1, entity.yScale || 1);
            if (block.position) ctx.translate(-block.position.x, -block.position.y);
            expand();
            ctx.restore();
        };

        walkDxfEntities(dxf.entities, dxf.blocks, drawEntity, drawInsert);
    }, []);

    // Collect points for auto-fit
    const computeBounds = useCallback((dxf: DxfDocument) => {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        const include = (p?: DxfPoint | null, radius = 0) => {
            if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
            minX = Math.min(minX, p.x - radius);
            minY = Math.min(minY, p.y - radius);
            maxX = Math.max(maxX, p.x + radius);
            maxY = Math.max(maxY, p.y + radius);
        };
        const walk = (entities: DxfEntity[]) => {
            entities.forEach(entity => {
                (entity.vertices || []).forEach(v => include(v));
                (entity.controlPoints || []).forEach(v => include(v));
                include(entity.center ?? null, entity.radius || 0);
                include(entity.position ?? null);
                include(entity.startPoint ?? null);
                // A text runs up and to the right of its insertion point, as
                // tall as its height and about 0.6 of it per character (the
                // sans-serif it is drawn in): the point alone cut titles off.
                if ((entity.type === 'TEXT' || entity.type === 'MTEXT') && entity.text) {
                    const at = entity.startPoint || entity.position;
                    const height = entity.height || 12;
                    if (at) {
                        include({ x: at.x, y: at.y + height });
                        include({ x: at.x + entity.text.length * height * 0.6, y: at.y });
                    }
                }
                if (entity.type === 'INSERT' && entity.name && dxf.blocks?.[entity.name]?.entities) {
                    include(entity.position ?? null);
                }
            });
        };
        walk(dxf.entities);
        if (!Number.isFinite(minX)) return null;
        return { minX, minY, maxX, maxY };
    }, []);

    const { canvasRef, fit, zoomCenter } = useCanvasViewport({ yUp: true, minScale: 1e-4, maxScale: 1e6, draw });

    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setError(null);

        (async () => {
            try {
                const [dxfModule, res] = await Promise.all([
                    import('dxf-parser'),
                    apiFetch(buildContentUrl(fileUuid, shareToken)),
                ]);
                const text = await res.text();
                if (cancelled) return;

                const DxfParser = (dxfModule.default || dxfModule) as new () => { parseSync(source: string): unknown };
                const parsed = new DxfParser().parseSync(text) as DxfDocument | null;
                if (!parsed || !Array.isArray(parsed.entities)) throw new Error('Failed to parse DXF');
                if (cancelled) return;

                dxfRef.current = parsed;
                setEntityCount(parsed.entities.length);
                // Whether the limits cut anything depends on the document, not
                // on the view, so it is found once here rather than per redraw.
                setTruncated(walkDxfEntities(parsed.entities, parsed.blocks, () => {}, (_e, _b, expand) => expand()).truncated);
                const bounds = computeBounds(parsed);
                fit(bounds ? [bounds.minX, bounds.minY, bounds.maxX, bounds.maxY] : null);
                setLoading(false);
            } catch (e) {
                if (!cancelled) {
                    setError(e instanceof Error ? e.message : String(e));
                    setLoading(false);
                }
            }
        })();

        return () => { cancelled = true; };
    }, [fileUuid, shareToken, computeBounds, fit]);

    if (error) {
        return (
            <StatusPane tone="error">{error}</StatusPane>
        );
    }

    return (
        // The drawing is painted in the file's own ACI colours, so this
        // rectangle is a media stage: `.vw-stage` owns the fixed ground the
        // canvas fills with `STAGE.ground`, and everything floating on it draws
        // from the `--on-media-*` family rather than the chrome tokens.
        // `.vw-shell` is here only for the "fill the slot I was given" box the
        // stage class does not carry on its own, and `.vw-stage--grab` owns the
        // grab/grabbing cursor - no `cursor` is passed to the canvas, because
        // an inline one would beat the class's `:active` rule.
        <div className="vw-shell vw-stage vw-stage--grab">
            {loading && <StatusPane tone="loading" overlay onMedia>{t('preview.loadingPreview')}</StatusPane>}
            {!compact && !loading && (
                <div className="vw-plate vw-plate--top-left vw-plate-dim">
                    {filename} · {t('preview.dxf.entityCount', { value: entityCount.toLocaleString() })}
                    {truncated && <span className="vw-plate-warning"> · {t('preview.dxf.blocksLimited')}</span>}
                </div>
            )}
            {!compact && (
                <div className={`vw-plate vw-plate--bottom-right ${styles.zoomControls}`}>
                    <button
                        type="button"
                        onClick={() => zoomCenter(1.3)}
                        aria-label={t('preview.zoomIn')}
                        title={t('preview.zoomIn')}
                        className={`vw-media-btn ${styles.zoomButton}`}
                    >
                        <Plus size={16} />
                    </button>
                    <button
                        type="button"
                        onClick={() => zoomCenter(1 / 1.3)}
                        aria-label={t('preview.zoomOut')}
                        title={t('preview.zoomOut')}
                        className={`vw-media-btn ${styles.zoomButton}`}
                    >
                        <Minus size={16} />
                    </button>
                </div>
            )}
            <canvas ref={canvasRef} className={styles.drawingCanvas} />
        </div>
    );
};

export default DxfPreview;
