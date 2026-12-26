import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Maximize2, PanelRight, Ruler } from 'lucide-react';
import { useCanvasViewport, type Bounds, type Viewport2D } from '../Common/useCanvasViewport';
import { useContentUrl } from '../Common/ShareContext';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { NARROW_BREAKPOINT, useElementWidth, usePanelOpen } from '../Common/useElementWidth';
import ViewerPanel from '../Common/ViewerPanel';
import { STAGE } from '../Common/viewerPalette';
import StatusPane from '../../../common/StatusPane';
import { loadCae2d, type Cae2dResult } from './cae2d/loadCae2d';
import type { Drawing } from './cae2d/drawModel';
import { layerColor } from './cae2d/palette';
import styles from './Cae2dPreview.module.css';

// One viewer for the 2D drawings (Jw_cad, SXF, ScanNCut, Specctra DSN, IPC-2581, ODB++ features) and for the
// files that are listed rather than drawn (ANSYS rst, Nastran OP2, ACIS). Layers are switched in the side panel.

interface Cae2dPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

type Tab = 'view' | 'info' | 'source';
interface Loaded { key: string; result?: Cae2dResult; error?: string }

/** Texts painted at most per frame, and the smallest size (px) at which one is worth painting. */
const MAX_TEXTS_DRAWN = 4000;
const MIN_TEXT_PX = 5;
/** Rows of a list shown; the rest are counted. */
const MAX_LIST_ROWS = 500;
const KNOWN_ERRORS = new Set(['TOO_LARGE', 'UNSUPPORTED', 'NOT_JWW', 'NOT_FCM', 'NOT_SXF', 'NOT_DSN', 'NOT_IPC2581', 'NOT_ODB', 'NOT_OP2', 'NOT_SAB', 'NO_FIGURES', 'NO_STEP', 'TOO_DEEP']);

/** The drawable content, whichever reader it came from. */
interface Scene {
    drawing: Drawing | null;
    /** x, y, x, y ... of a point cloud (an ACIS model seen from +Z). */
    points: number[] | null;
    bbox: Bounds;
}

function sceneOf(result: Cae2dResult): Scene {
    if (result.kind === 'drawing') return { drawing: result.drawing, points: null, bbox: result.drawing.bbox };
    const pts = result.inspection.points;
    if (!pts || pts.length < 3) return { drawing: null, points: null, bbox: [0, 0, 1, 1] };
    const flat: number[] = [];
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i + 2 < pts.length; i += 3) {
        const x = pts[i], y = pts[i + 1];
        flat.push(x, y);
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    return { drawing: null, points: flat, bbox: [x0, y0, x1, y1] };
}

const Cae2dPreview: React.FC<Cae2dPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const url = useContentUrl(fileUuid, { shareToken });
    const loadKey = `${fileUuid}|${shareToken ?? ''}`;
    const [load, setLoad] = useState<Loaded | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        (async () => {
            try {
                const result = await loadCae2d(url, filename, signal);
                if (!signal.aborted) setLoad({ key: loadKey, result });
            } catch (e) {
                if (!signal.aborted) setLoad({ key: loadKey, error: e instanceof Error ? e.message : String(e) });
            }
        })();
        return () => controller.abort();
    }, [url, filename, loadKey]);

    const cur = load && load.key === loadKey ? load : null;
    if (!cur) return <div className="vw-shell"><StatusPane tone="loading">{t('preview.cae2d.parsing')}</StatusPane></div>;
    if (cur.error || !cur.result) {
        const known = !!cur.error && KNOWN_ERRORS.has(cur.error);
        return <div className="vw-shell"><StatusPane tone="error">{known ? t(`preview.cae2d.err_${cur.error}`) : t('preview.cae2d.errOther', { message: cur.error ?? '' })}</StatusPane></div>;
    }
    return <Cae2dView key={loadKey} filename={filename} result={cur.result} />;
};

// The canvas hook attaches to the canvas that exists when it mounts, so the view is its own component: it only
// mounts once the file is parsed, and its canvas stays in the tree (hidden) while another tab is shown.
const Cae2dView: React.FC<{ filename: string; result: Cae2dResult }> = ({ filename, result }) => {
    const { t } = useTranslation();
    const rootRef = useRef<HTMLDivElement>(null);
    const narrow = useElementWidth(rootRef) < NARROW_BREAKPOINT;
    const panel = usePanelOpen(narrow);
    const [tab, setTab] = useState<Tab | null>(null);
    const [hiddenLayers, setHiddenLayers] = useState<Set<number>>(new Set());
    const scene = useMemo(() => sceneOf(result), [result]);
    const sceneRef = useRef<Scene | null>(null);
    const hiddenRef = useRef<Set<number> | null>(null);
    useEffect(() => { sceneRef.current = scene; hiddenRef.current = hiddenLayers; });

    const draw = useCallback((ctx: CanvasRenderingContext2D, v: Viewport2D) => {
        ctx.fillStyle = STAGE.ground;
        ctx.fillRect(0, 0, v.w, v.h);
        const s = sceneRef.current;
        if (!s) return;
        const off = hiddenRef.current;
        const { k, ox, oy } = v;
        const sx = (x: number) => x * k + ox;
        const sy = (y: number) => oy - y * k;
        if (s.points) {
            ctx.fillStyle = layerColor(0);
            const p = s.points;
            for (let i = 0; i + 1 < p.length; i += 2) ctx.fillRect(sx(p[i]) - 0.75, sy(p[i + 1]) - 0.75, 1.5, 1.5);
        }
        const d = s.drawing;
        if (!d) return;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        for (const poly of d.polys) {
            if (off?.has(poly.layer)) continue;
            const pts = poly.pts;
            const color = d.layers[poly.layer].color;
            ctx.beginPath();
            ctx.moveTo(sx(pts[0]), sy(pts[1]));
            for (let i = 2; i + 1 < pts.length; i += 2) ctx.lineTo(sx(pts[i]), sy(pts[i + 1]));
            if (poly.closed) ctx.closePath();
            if (poly.fill) { ctx.fillStyle = color; ctx.fill(); }
            if (!poly.fill || poly.width > 0) {
                ctx.strokeStyle = color;
                ctx.lineWidth = Math.max(1, poly.width * k);
                ctx.stroke();
            }
        }
        let shown = 0;
        for (const tx of d.texts) {
            if (shown >= MAX_TEXTS_DRAWN) break;
            if (off?.has(tx.layer)) continue;
            const px = tx.height * k;
            if (px < MIN_TEXT_PX) continue;
            const x = sx(tx.x), y = sy(tx.y);
            if (x < -200 || y < -200 || x > v.w + 200 || y > v.h + 200) continue;
            ctx.save();
            ctx.translate(x, y);
            ctx.rotate(-tx.angle);
            ctx.fillStyle = d.layers[tx.layer].color;
            ctx.font = `${Math.min(px, 200)}px sans-serif`;
            ctx.fillText(tx.text, 0, 0);
            ctx.restore();
            shown++;
        }
    }, []);

    const { canvasRef, fit, requestDraw, zoomCenter } = useCanvasViewport({ yUp: true, draw });

    const hasView = !!scene && (scene.drawing !== null || scene.points !== null);
    const text = result.kind === 'drawing' ? result.text : null;
    const tabs = useMemo(() => {
        const items: { key: Tab; label: string }[] = [];
        if (hasView) items.push({ key: 'view', label: t('preview.cae2d.view') });
        items.push({ key: 'info', label: t('preview.cae2d.info') });
        if (text) items.push({ key: 'source', label: t('preview.cae2d.source') });
        return items;
    }, [hasView, text, t]);
    const active: Tab = tab && tabs.some(i => i.key === tab) ? tab : tabs[0].key;

    useEffect(() => {
        if (active === 'view') requestAnimationFrame(() => fit(scene.bbox));
    }, [scene, active, fit]);
    useEffect(() => { requestDraw(); }, [hiddenLayers, requestDraw]);

    const toggleLayer = (i: number) => {
        const next = new Set(hiddenLayers);
        if (next.has(i)) next.delete(i); else next.add(i);
        setHiddenLayers(next);
    };

    const drawing = scene.drawing;
    const rows = result.kind === 'drawing' ? result.drawing.info : result.inspection.rows;
    const notes = result.kind === 'drawing' ? result.drawing.notes : [];
    const list = result.kind === 'inspection' ? result.inspection.list : [];
    const partial = result.kind === 'inspection' && result.inspection.partial;
    const listKind = result.kind === 'inspection' ? result.inspection.listKind : null;

    return (
        <div ref={rootRef} className="vw-shell">
            <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                <Ruler size={15} />
                <span className="vw-bar-title">{filename}</span>
                <div className="vw-bar-tabs">
                    <ViewModeTabs active={active} items={tabs} onChange={setTab} stretch={narrow} />
                </div>
                {active === 'view' && (
                    <div className="vw-bar-actions">
                        <button type="button" onClick={() => fit(scene.bbox)} title={t('preview.fitToScreen')} className="ui-tab-btn">
                            <Maximize2 size={13} />{!narrow && <> {t('preview.fitToScreen')}</>}
                        </button>
                        {drawing && (
                            <button type="button" onClick={panel.toggle} aria-expanded={panel.open} aria-label={t('preview.cae2d.layers')} title={t('preview.cae2d.layers')} className={`ui-tab-btn${panel.open ? ' is-active' : ''}`}>
                                <PanelRight size={13} />
                            </button>
                        )}
                    </div>
                )}
            </div>

            <div className={styles.workspace}>
                <div className={active === 'view' ? 'vw-stage' : `vw-stage ${styles.stageOff}`}>
                    <canvas ref={canvasRef} className={styles.canvas} />
                    <div className={`vw-plate ${styles.zoomControls}`}>
                        <button type="button" onClick={() => zoomCenter(1.3)} aria-label={t('preview.zoomIn')} title={t('preview.zoomIn')} className={`vw-media-btn ${styles.zoomButton}`}>+</button>
                        <button type="button" onClick={() => zoomCenter(1 / 1.3)} aria-label={t('preview.zoomOut')} title={t('preview.zoomOut')} className={`vw-media-btn ${styles.zoomButton}`}>−</button>
                    </div>
                </div>
                {active === 'view' && panel.open && drawing && (
                    <ViewerPanel drawer={narrow} onClose={panel.close} className="vw-scroll">
                        <div className="vw-section">{t('preview.cae2d.layers')}<span className={styles.spacer} /><span>{drawing.layers.length}</span></div>
                        {drawing.layers.map((l, i) => (
                            <button key={i} type="button" aria-pressed={!hiddenLayers.has(i)} className={`vw-row${hiddenLayers.has(i) ? '' : ' is-active'}`} onClick={() => toggleLayer(i)}>
                                <span className="vw-swatch" style={{ background: l.color }} />
                                <span className="vw-row-name ui-text-ellipsis" title={l.key}>{l.key}</span>
                                <span className="vw-row-count">{l.count.toLocaleString()}</span>
                            </button>
                        ))}
                    </ViewerPanel>
                )}
                {active === 'info' && (
                    <div className={`vw-scroll ${styles.infoPane}`}>
                        {rows.length > 0 && (
                            <table className={styles.table}>
                                <tbody>
                                    {rows.map(([k, v], i) => <tr key={i}><td className={`${styles.cell} ${styles.keyCell}`}>{k}</td><td className={styles.cell}>{v}</td></tr>)}
                                </tbody>
                            </table>
                        )}
                        {list.length > 0 && listKind && (
                            <>
                                <div className="vw-section">{t(`preview.cae2d.list.${listKind}`)}<span className={styles.spacer} /><span>{list.length.toLocaleString()}</span></div>
                                <table className={styles.table}>
                                    <tbody>
                                        {list.slice(0, MAX_LIST_ROWS).map(([k, v], i) => <tr key={i}><td className={`${styles.cell} ${styles.keyCell}`}>{k}</td><td className={styles.cell}>{v}</td></tr>)}
                                    </tbody>
                                </table>
                                {list.length > MAX_LIST_ROWS && <div className="vw-note">{t('preview.cae2d.listTruncated', { count: MAX_LIST_ROWS })}</div>}
                            </>
                        )}
                        {partial && <div className="vw-note">{t('preview.cae2d.partial')}</div>}
                        {result.kind === 'inspection' && <div className="vw-note">{t('preview.cae2d.inspectOnly')}</div>}
                        {notes.map(n => <div key={n} className={`vw-note ${styles.noteLine}`}>{t(`preview.cae2d.note.${n}`)}</div>)}
                    </div>
                )}
                {active === 'source' && text && <pre className={`vw-scroll ${styles.source}`}>{text}</pre>}
            </div>
        </div>
    );
};

export default Cae2dPreview;
