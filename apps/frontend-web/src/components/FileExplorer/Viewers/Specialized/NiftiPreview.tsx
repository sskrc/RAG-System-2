import React, { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Brain, Columns2, PanelRight, Square } from 'lucide-react';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { NARROW_BREAKPOINT, useElementWidth, usePanelOpen } from '../Common/useElementWidth';
import { STAGE } from '../Common/viewerPalette';
import StatusPane from '../../../common/StatusPane';
import {
    INTENT_NAMES, NiftiError, XFORM_NAMES, loadNifti, spatialUnit, temporalUnit, voxelColor, voxelValue,
    type NiftiVolume,
} from './nifti/niftiParser';
import { AbortedError, InflateTooLargeError, MAX_INFLATED_BYTES } from './nifti/gzip';
import { fetchNiftiBytes } from './nifti/fetchNifti';
import {
    VIEWS, applyAffine, colToVoxel, extractSlice, fitSlice, orientationOf, rowToVoxel, sliceGeometry, sliceStride, strideSize,
    voxelSpacing, voxelToCol, voxelToRow, voxelToWorld,
    type Affine, type AffineSource, type Convention, type Orientation, type SliceGeometry, type ViewName,
} from './nifti/orientation';
import { formatValue, renderColor, renderScalar, volumeStats } from './nifti/render';
import { COLORMAPS, CROSSHAIR, LABEL_HALO, LABEL_INK, buildLut, lutGradient, type ColormapName } from './nifti/palette';
import styles from './NiftiPreview.module.css';
import ViewerPanel from '../Common/ViewerPanel';
import { useContentUrl, useFileUrls } from '../Common/ShareContext';
import { medVolumeReader } from './nifti/medVolume';

// NIfTI-1 / NIfTI-2 (.nii, .nii.gz) neuroimaging viewer: three orthogonal
// slices in the standard orientation, linked crosshair, window/level, 4D.

interface NiftiPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

interface Loaded {
    vol: NiftiVolume;
    affine: Affine;
    source: AffineSource;
    orient: Orientation;
    spacing: [number, number, number];
    /** Read by the NRRD / MetaImage readers: the format's name and header fields (no qform / sform to show). */
    med?: { format: string; info: [string, string][] };
}

type Phase = { kind: 'fetch' } | { kind: 'inflate'; mb: number } | { kind: 'parse' };
type LoadError = { code: string; detail?: string };
type Preset = 'auto' | 'full' | 'header' | 'custom';
type Layout = 'grid' | 'single';
type Pos = [number, number, number];

/** Room around a slice for the side letters. */
const LABEL_MARGIN = 18;
/** Extra room under a slice for the slider plate. */
const SLIDER_ROOM = 40;

const toError = (e: unknown): LoadError => {
    if (e instanceof NiftiError) return { code: e.code, detail: e.detail };
    if (e instanceof InflateTooLargeError) return { code: 'TOO_LARGE' };
    return { code: 'OTHER', detail: e instanceof Error ? e.message : String(e) };
};

const fmtMm = (v: number) => (Math.abs(v) >= 1000 ? v.toFixed(0) : v.toFixed(1));
const fmtNum = (v: number) => (Number.isInteger(v) ? String(v) : formatValue(v));

// ─────────────────────────── one slice pane ───────────────────────────

interface PaneProps {
    loaded: Loaded;
    geom: SliceGeometry;
    fixed: number;
    t: number;
    pos: Pos;
    lo: number;
    hi: number;
    lut: Uint8Array;
    title: string;
    showSlider: boolean;
    onPick: (geom: SliceGeometry, hVoxel: number, vVoxel: number) => void;
    /** dir = +1 moves towards +world (S / A / R). */
    onStep: (geom: SliceGeometry, dir: number) => void;
    onSliceSet: (geom: SliceGeometry, voxel: number) => void;
    onWindowStart: () => void;
    onWindowMove: (dx: number, dy: number) => void;
}

const SlicePane: React.FC<PaneProps> = ({
    loaded, geom, fixed, t, pos, lo, hi, lut, title, showSlider, onPick, onStep, onSliceSet, onWindowStart, onWindowMove,
}) => {
    const hostRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const bufRef = useRef<{ off: HTMLCanvasElement; img: ImageData; values: Float32Array } | null>(null);
    const dragRef = useRef<{ mode: 'pick' | 'window'; x: number; y: number } | null>(null);
    const crossCol = voxelToCol(geom, pos[geom.hAxis]);
    const crossRow = voxelToRow(geom, pos[geom.vAxis]);

    // Imperative, reading the host's size at draw time: a ResizeObserver's
    // first notification can arrive frames late, and the pane must paint as
    // soon as it mounts.
    const draw = useEffectEvent(() => {
        const canvas = canvasRef.current, host = hostRef.current;
        if (!canvas || !host) return;
        const size = { w: host.clientWidth, h: host.clientHeight };
        if (size.w < 2 || size.h < 2) return;
        const { vol } = loaded;
        const W = geom.width, H = geom.height;
        // A slice with more pixels than `MAX_SLICE_PIXELS` is sampled; the
        // buffers are the sampled size and are stretched over the slice's
        // whole rectangle below, so the crosshair and picking stay in voxels.
        const stride = sliceStride(geom);
        const SW = strideSize(W, stride), SH = strideSize(H, stride);
        let buf = bufRef.current;
        if (!buf || buf.img.width !== SW || buf.img.height !== SH) {
            const off = buf?.off ?? document.createElement('canvas');
            off.width = SW; off.height = SH;
            buf = { off, img: new ImageData(SW, SH), values: new Float32Array(SW * SH) };
            bufRef.current = buf;
        }
        if (vol.components === 1) {
            extractSlice(vol, geom, fixed, t, buf.values, stride);
            renderScalar(buf.values, SW * SH, lo, hi, lut, buf.img.data);
        } else {
            renderColor(vol, geom, fixed, t, buf.img.data, stride);
        }
        buf.off.getContext('2d')?.putImageData(buf.img, 0, 0);

        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const cw = Math.round(size.w * dpr), ch = Math.round(size.h * dpr);
        if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.fillStyle = STAGE.ground;
        ctx.fillRect(0, 0, size.w, size.h);
        const f = fitSlice(size.w, size.h, geom, LABEL_MARGIN, showSlider ? SLIDER_ROOM : 0);
        const dw = W * f.sx, dh = H * f.sy;
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(buf.off, f.ox, f.oy, dw, dh);

        // Crosshair through the centre of the current voxel.
        const cx = Math.round(f.ox + (crossCol + 0.5) * f.sx) + 0.5;
        const cy = Math.round(f.oy + (crossRow + 0.5) * f.sy) + 0.5;
        ctx.strokeStyle = CROSSHAIR;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(f.ox, cy); ctx.lineTo(f.ox + dw, cy);
        ctx.moveTo(cx, f.oy); ctx.lineTo(cx, f.oy + dh);
        ctx.stroke();

        // Side letters, just outside the middle of each edge of the slice.
        ctx.font = '600 12px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.lineWidth = 3;
        ctx.strokeStyle = LABEL_HALO;
        ctx.fillStyle = LABEL_INK;
        const m = LABEL_MARGIN / 2;
        const midY = f.oy + dh / 2, midX = f.ox + dw / 2;
        const spots: [string, number, number][] = [
            [geom.labels[0], Math.max(m, f.ox - m), midY], [geom.labels[1], Math.min(size.w - m, f.ox + dw + m), midY],
            [geom.labels[2], midX, Math.max(m, f.oy - m)], [geom.labels[3], midX, f.oy + dh + m],
        ];
        for (const [txt, x, y] of spots) { ctx.strokeText(txt, x, y); ctx.fillText(txt, x, y); }
    });

    useEffect(() => {
        const el = hostRef.current;
        if (!el) return;
        const ro = new ResizeObserver(() => draw());
        ro.observe(el);
        draw();
        return () => ro.disconnect();
    }, []);
    useEffect(() => { draw(); }, [loaded, geom, fixed, t, lo, hi, lut, crossCol, crossRow, showSlider]);

    const pickAt = (clientX: number, clientY: number) => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const r = canvas.getBoundingClientRect();
        const f = fitSlice(r.width, r.height, geom, LABEL_MARGIN, showSlider ? SLIDER_ROOM : 0);
        const col = Math.max(0, Math.min(geom.width - 1, Math.floor((clientX - r.left - f.ox) / f.sx)));
        const row = Math.max(0, Math.min(geom.height - 1, Math.floor((clientY - r.top - f.oy) / f.sy)));
        onPick(geom, colToVoxel(geom, col), rowToVoxel(geom, row));
    };

    const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
        if (e.button === 2) {
            dragRef.current = { mode: 'window', x: e.clientX, y: e.clientY };
            onWindowStart();
        } else if (e.button === 0) {
            dragRef.current = { mode: 'pick', x: e.clientX, y: e.clientY };
            pickAt(e.clientX, e.clientY);
        } else return;
        e.currentTarget.setPointerCapture(e.pointerId);
        e.preventDefault();
    };
    const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
        const d = dragRef.current;
        if (!d) return;
        if (d.mode === 'pick') pickAt(e.clientX, e.clientY);
        else onWindowMove(e.clientX - d.x, e.clientY - d.y);
    };
    const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
        dragRef.current = null;
        if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    };

    // Wheel = slices. Registered by hand because React's wheel listener is
    // passive and the page must not scroll underneath.
    const onWheel = useEffectEvent((e: WheelEvent) => {
        e.preventDefault();
        if (e.deltaY === 0) return;
        onStep(geom, e.deltaY < 0 ? 1 : -1);
    });
    useEffect(() => {
        const el = canvasRef.current;
        if (!el) return;
        const h = (e: WheelEvent) => onWheel(e);
        el.addEventListener('wheel', h, { passive: false });
        return () => el.removeEventListener('wheel', h);
    }, []);

    const n = loaded.vol[(['nx', 'ny', 'nz'] as const)[geom.fixedAxis]];
    // The slider runs towards +world (up = superior / anterior / right).
    const sliderValue = geom.fixedFlip ? n - 1 - fixed : fixed;

    return (
        // Stretched: inside the single-pane stage (a centring flex box) the
        // pane would otherwise collapse to its content, and the canvas is
        // absolutely positioned.
        <div ref={hostRef} className={`vw-stage ${styles.slicePane}`}>
            <canvas
                ref={canvasRef}
                className={styles.sliceCanvas}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerUp}
                onContextMenu={e => e.preventDefault()}
            />
            <div className={`vw-plate vw-plate--top-left ${styles.sliceLabel}`}>
                <span>{title}</span>
                <span className="vw-plate-dim">{fixed + 1} / {n}</span>
            </div>
            {showSlider && n > 1 && (
                <div className={`vw-plate vw-plate--bottom ${styles.sliceSliderPlate}`}>
                    <input
                        type="range" min={0} max={n - 1} step={1} value={sliderValue}
                        onChange={e => { const v = +e.target.value; onSliceSet(geom, geom.fixedFlip ? n - 1 - v : v); }}
                        className={styles.sliceSlider}
                        aria-label={title}
                    />
                </div>
            )}
        </div>
    );
};

// ─────────────────────────── the viewer ───────────────────────────

const NiftiPreview: React.FC<NiftiPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const urls = useFileUrls({ shareToken });
    const { t } = useTranslation();
    const rootRef = useRef<HTMLDivElement>(null);
    const width = useElementWidth(rootRef);
    const narrow = width > 0 && width < NARROW_BREAKPOINT;
    const panel = usePanelOpen(narrow);

    const [phase, setPhase] = useState<Phase | null>({ kind: 'fetch' });
    const [error, setError] = useState<LoadError | null>(null);
    const [loaded, setLoaded] = useState<Loaded | null>(null);

    const [pos, setPos] = useState<Pos>([0, 0, 0]);
    const [time, setTime] = useState(0);
    const [preset, setPreset] = useState<Preset>('auto');
    const [custom, setCustom] = useState<{ lo: number; hi: number }>({ lo: 0, hi: 1 });
    const [cmap, setCmap] = useState<ColormapName>('grayscale');
    const [convention, setConvention] = useState<Convention>('radiological');
    const [layoutPref, setLayoutPref] = useState<{ narrow: boolean; layout: Layout } | null>(null);
    const [singleView, setSingleView] = useState<ViewName>('axial');
    const windowStartRef = useRef<{ lo: number; hi: number } | null>(null);

    // Another file: back to the fetch phase in this render, not in the effect.
    const loadKey = `${fileUuid}\u0000${shareToken ?? ''}`;
    const [loadedKey, setLoadedKey] = useState(loadKey);
    if (loadedKey !== loadKey) {
        setLoadedKey(loadKey);
        setPhase({ kind: 'fetch' });
        setError(null);
        setLoaded(null);
    }

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        (async () => {
            try {
                // NRRD and MetaImage bring their own readers for the same volume model.
                const medReader = medVolumeReader(filename);
                let med: Loaded['med'];
                let vol: NiftiVolume;
                if (medReader) {
                    const opened = await medReader({
                        filename, contentUrl,
                        siblingUrl: path => urls.relativeAssetUrl(fileUuid, path),
                        signal,
                    });
                    if (signal.aborted) return;
                    vol = opened.vol;
                    med = { format: opened.format, info: opened.info };
                } else {
                    // Streamed, inflated on the way, and read only as far as the
                    // header says the volume reaches (fetchNifti.ts).
                    const bytes = await fetchNiftiBytes(contentUrl, {
                        signal,
                        onInflate: n => { if (!signal.aborted) setPhase({ kind: 'inflate', mb: Math.round(n / 1048576) }); },
                    });
                    if (signal.aborted) return;
                    setPhase({ kind: 'parse' });
                    await new Promise(r => setTimeout(r, 0));
                    if (signal.aborted) return;
                    vol = loadNifti(bytes);
                }
                const { affine, source } = voxelToWorld(vol.header);
                const orient = orientationOf(affine);
                const spacing = voxelSpacing(affine);
                setLoaded({ vol, affine, source, orient, spacing, med });
                setPos([vol.nx >> 1, vol.ny >> 1, vol.nz >> 1]);
                setTime(0);
                const h = vol.header;
                setPreset(h.calMax > h.calMin && Number.isFinite(h.calMax) && Number.isFinite(h.calMin) ? 'header' : 'auto');
                setPhase(null);
            } catch (e) {
                if (signal.aborted || e instanceof AbortedError) return;
                setError(toError(e));
                setPhase(null);
            }
        })();
        return () => controller.abort();
    }, [contentUrl, urls, fileUuid, filename]);

    const vol = loaded?.vol ?? null;
    const scalar = vol ? vol.components === 1 : true;
    const stats = useMemo(() => (vol && vol.components === 1 ? volumeStats(vol, time) : null), [vol, time]);

    const win = useMemo(() => {
        if (preset === 'custom' || !stats || !vol) return custom;
        if (preset === 'header') return { lo: vol.header.calMin, hi: vol.header.calMax };
        if (preset === 'full') return { lo: stats.min, hi: stats.max };
        return stats.p98 > stats.p2 ? { lo: stats.p2, hi: stats.p98 } : { lo: stats.min, hi: stats.max };
    }, [preset, custom, stats, vol]);

    const lut = useMemo(() => buildLut(cmap), [cmap]);

    const geoms = useMemo(() => {
        if (!loaded) return null;
        const dims: [number, number, number] = [loaded.vol.nx, loaded.vol.ny, loaded.vol.nz];
        return Object.fromEntries(VIEWS.map(v => [v, sliceGeometry(v, dims, loaded.orient, loaded.spacing, convention)])) as Record<ViewName, SliceGeometry>;
    }, [loaded, convention]);

    // A 2D image (one axis of length 1) has only one plane worth showing.
    const usable = useMemo(() => {
        if (!geoms) return VIEWS;
        const ok = VIEWS.filter(v => geoms[v].width > 1 && geoms[v].height > 1);
        return ok.length ? ok : VIEWS;
    }, [geoms]);
    const onlyOne = usable.length === 1;
    const layout: Layout = onlyOne ? 'single' : (layoutPref && layoutPref.narrow === narrow ? layoutPref.layout : (narrow ? 'single' : 'grid'));
    const activeView: ViewName = usable.includes(singleView) ? singleView : usable[0];

    const onPick = (g: SliceGeometry, hv: number, vv: number) => {
        setPos(p => {
            const n: Pos = [...p];
            n[g.hAxis] = hv; n[g.vAxis] = vv;
            return n[0] === p[0] && n[1] === p[1] && n[2] === p[2] ? p : n;
        });
    };
    const onSliceSet = (g: SliceGeometry, voxel: number) => {
        setPos(p => { const n: Pos = [...p]; n[g.fixedAxis] = voxel; return n; });
    };
    const onStep = (g: SliceGeometry, dir: number) => {
        if (!vol) return;
        const max = [vol.nx, vol.ny, vol.nz][g.fixedAxis] - 1;
        const d = g.fixedFlip ? -dir : dir;
        setPos(p => {
            const v = Math.max(0, Math.min(max, p[g.fixedAxis] + d));
            if (v === p[g.fixedAxis]) return p;
            const n: Pos = [...p]; n[g.fixedAxis] = v; return n;
        });
    };
    const onWindowStart = () => { windowStartRef.current = { lo: win.lo, hi: win.hi }; };
    const onWindowMove = (dx: number, dy: number) => {
        const s = windowStartRef.current;
        if (!s || !stats) return;
        const range = Math.max(stats.max - stats.min, 1e-12);
        const w0 = s.hi - s.lo, c0 = (s.hi + s.lo) / 2;
        const w = Math.max(range / 1000, w0 + (dx * range) / 400);
        const c = c0 - (dy * range) / 400;
        setCustom({ lo: c - w / 2, hi: c + w / 2 });
        setPreset('custom');
    };
    const setLevelWidth = (level: number, w: number) => {
        setCustom({ lo: level - w / 2, hi: level + w / 2 });
        setPreset('custom');
    };

    // ─────────── readout ───────────
    const readout = useMemo(() => {
        if (!loaded) return null;
        const [i, j, k] = pos;
        const world = applyAffine(loaded.affine, i, j, k);
        const value = loaded.vol.components === 1
            ? formatValue(voxelValue(loaded.vol, i, j, k, time))
            : `(${voxelColor(loaded.vol, i, j, k, time).join(', ')})`;
        return { ijk: `${i}, ${j}, ${k}`, mm: world.map(fmtMm).join(', '), value };
    }, [loaded, pos, time]);

    const errorText = (e: LoadError): string => {
        switch (e.code) {
            case 'NOT_NIFTI': return t('preview.nifti.errNotNifti');
            case 'PAIR_FILE': return t('preview.nifti.errPair');
            case 'UNSUPPORTED_DTYPE': return t('preview.nifti.errDtype', { code: e.detail ?? '?' });
            case 'BAD_DIMS': return t('preview.nifti.errDims', { detail: e.detail ?? '' });
            case 'TRUNCATED': return t('preview.nifti.errTruncated');
            case 'BAD_HEADER': return t('preview.nifti.errHeader', { detail: e.detail ?? '' });
            case 'UNSUPPORTED_ENCODING': return t('preview.nifti.errEncoding', { detail: e.detail ?? '' });
            case 'MISSING_DATA': return t('preview.nifti.errMissingData', { name: e.detail ?? '' });
            case 'TOO_LARGE': return t('preview.nifti.errTooLarge', { limit: Math.round(MAX_INFLATED_BYTES / 1048576) });
            default: return t('preview.nifti.errGeneric', { message: e.detail ?? '' });
        }
    };
    const phaseText = (p: Phase): string =>
        p.kind === 'inflate' ? t('preview.nifti.inflating', { mb: p.mb })
            : p.kind === 'parse' ? t('preview.nifti.parsing')
                : t('preview.nifti.loading');

    const viewTitle = (v: ViewName) => (v === 'axial' ? t('preview.nifti.viewAxial') : v === 'coronal' ? t('preview.nifti.viewCoronal') : t('preview.nifti.viewSagittal'));

    const renderPane = (v: ViewName) => {
        if (!loaded || !geoms) return null;
        const g = geoms[v];
        return (
            <SlicePane
                key={v}
                loaded={loaded} geom={g} fixed={pos[g.fixedAxis]} t={time} pos={pos}
                lo={win.lo} hi={win.hi} lut={lut}
                title={viewTitle(v)}
                showSlider={layout === 'single' || !narrow}
                onPick={onPick} onStep={onStep} onSliceSet={onSliceSet}
                onWindowStart={onWindowStart} onWindowMove={onWindowMove}
            />
        );
    };

    // Two renderings of the same readout: chrome ink in the panel, on-media
    // ink on the plates that float over the slices.
    const readoutRows = readout && loaded ? [
        [t('preview.nifti.voxel'), readout.ijk],
        [t('preview.nifti.world'), `${readout.mm} ${spatialUnit(loaded.vol.header.xyztUnits) || 'mm'}`],
        [t('preview.nifti.value'), readout.value],
    ] : null;
    const readoutPanel = readoutRows && (
        <div className="vw-kv">
            {readoutRows.map(([k, v]) => (
                <React.Fragment key={k}><span className="vw-kv-key">{k}</span><span className="vw-kv-value">{v}</span></React.Fragment>
            ))}
        </div>
    );
    const readoutPlate = readoutRows && (
        <div className={styles.readoutGrid}>
            {readoutRows.map(([k, v]) => (
                <React.Fragment key={k}><span className="vw-plate-dim">{k}</span><span>{v}</span></React.Fragment>
            ))}
        </div>
    );

    const h = vol?.header;
    const unit = h ? spatialUnit(h.xyztUnits) : '';
    const tunit = h ? temporalUnit(h.xyztUnits) : '';
    const dimText = vol ? `${vol.nx} × ${vol.ny} × ${vol.nz}${vol.nvol > 1 ? ` × ${vol.nvol}` : ''}` : '';
    const range = stats ? Math.max(stats.max - stats.min, 1e-12) : 1;
    const level = (win.lo + win.hi) / 2, winWidth = win.hi - win.lo;
    const sliderStep = range / 1000;

    const layoutItems = [
        { key: 'grid' as Layout, label: <><Columns2 size={13} />{!narrow && <> {t('preview.nifti.layoutGrid')}</>}</> },
        { key: 'single' as Layout, label: <><Square size={13} />{!narrow && <> {t('preview.nifti.layoutSingle')}</>}</> },
    ];
    const viewItems = usable.map(v => ({ key: v, label: viewTitle(v) }));

    return (
        <div ref={rootRef} className={`vw-shell ${styles.shell}`}>
            <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                <Brain size={15} />
                <span className="vw-bar-title">{filename}</span>
                {vol && !narrow && <span className="vw-bar-note">{dimText} · {h!.datatypeName} · {loaded!.orient.code}</span>}
                {loaded && layout === 'single' && !onlyOne && (
                    <div className="vw-bar-tabs">
                        <ViewModeTabs active={activeView} items={viewItems} onChange={setSingleView} stretch={narrow} />
                    </div>
                )}
                <div className="vw-bar-actions">
                    {loaded && !onlyOne && (
                        <ViewModeTabs active={layout} items={layoutItems} onChange={l => setLayoutPref({ narrow, layout: l })} />
                    )}
                    <button type="button" onClick={panel.toggle} aria-expanded={panel.open} title={t('preview.nifti.togglePanel')} className={`ui-tab-btn${panel.open ? ' is-active' : ''}`}>
                        <PanelRight size={13} />
                    </button>
                </div>
            </div>

            <div className={styles.body}>
                <div className={styles.mainColumn}>
                    {loaded && layout === 'grid' ? (
                        <div className={`vw-ground ${styles.paneGrid}`}>
                            {renderPane('axial')}
                            {renderPane('coronal')}
                            {renderPane('sagittal')}
                            <div className="vw-stage">
                                <div className="vw-plate vw-plate--block">
                                    {readoutPlate}
                                </div>
                                <div className={`vw-plate vw-plate--bottom-right vw-plate--block vw-hint ${styles.gridHint}`}>{t('preview.nifti.hint')}</div>
                            </div>
                        </div>
                    ) : (
                        <div className="vw-stage">
                            {loaded && renderPane(activeView)}
                            {loaded && readout && !narrow && (
                                <div className={`vw-plate vw-plate--top-right vw-plate--block ${styles.readoutCorner}`}>
                                    {readoutPlate}
                                </div>
                            )}
                            {phase && <StatusPane tone="loading" overlay onMedia>{phaseText(phase)}</StatusPane>}
                            {error && <StatusPane tone="error" overlay onMedia>{errorText(error)}</StatusPane>}
                        </div>
                    )}
                    {/* Narrow: the readout plate would cover the slice, so it
                        becomes one line of chrome under the stage. */}
                    {narrow && readout && layout === 'single' && (
                        <div className="vw-note vw-note--ruled-top ui-text-ellipsis">
                            {readout.ijk} · {readout.mm} {unit || 'mm'} · {t('preview.nifti.value')} {readout.value}
                        </div>
                    )}
                    {vol && vol.nvol > 1 && (
                        <div className="vw-bar vw-bar--bottom">
                            <span>{t('preview.nifti.volume')}</span>
                            <input
                                type="range" min={0} max={vol.nvol - 1} step={1} value={time}
                                onChange={e => setTime(+e.target.value)}
                                className={styles.volumeSlider}
                                aria-label={t('preview.nifti.volume')}
                            />
                            <span className="vw-bar-note">{time + 1} / {vol.nvol}</span>
                        </div>
                    )}
                </div>

                {panel.open && loaded && h && (
                    <>
                        <ViewerPanel drawer={narrow} onClose={panel.close} wide className="vw-scroll">
                            <div className="vw-section">{t('preview.nifti.display')}</div>
                            {scalar ? (
                                <>
                                    <div className={styles.colormapButtons}>
                                        {COLORMAPS.map(c => (
                                            <button key={c} className={`ui-tab-btn${cmap === c ? ' is-active' : ''}`} onClick={() => setCmap(c)}>
                                                {c === 'grayscale' ? t('preview.nifti.cmapGray') : c === 'hot' ? t('preview.nifti.cmapHot') : t('preview.nifti.cmapViridis')}
                                            </button>
                                        ))}
                                    </div>
                                    {/* The colormap itself, as the slices are painted. */}
                                    <div className={styles.colormapBar} style={{ background: lutGradient(cmap) }} />
                                </>
                            ) : (
                                <div className="vw-note">{t('preview.nifti.colorData')}</div>
                            )}

                            <div className="vw-section">{t('preview.nifti.convention')}</div>
                            <div className={styles.conventionButtons}>
                                <button className={`ui-tab-btn${convention === 'radiological' ? ' is-active' : ''}`} onClick={() => setConvention('radiological')}>{t('preview.nifti.radiological')}</button>
                                <button className={`ui-tab-btn${convention === 'neurological' ? ' is-active' : ''}`} onClick={() => setConvention('neurological')}>{t('preview.nifti.neurological')}</button>
                            </div>

                            {scalar && stats && (
                                <>
                                    <div className="vw-section">{t('preview.nifti.window')}</div>
                                    <div className={styles.windowPresets}>
                                        <button className={`ui-tab-btn${preset === 'auto' ? ' is-active' : ''}`} onClick={() => setPreset('auto')}>{t('preview.nifti.presetAuto')}</button>
                                        <button className={`ui-tab-btn${preset === 'full' ? ' is-active' : ''}`} onClick={() => setPreset('full')}>{t('preview.nifti.presetFull')}</button>
                                        {h.calMax > h.calMin && (
                                            <button className={`ui-tab-btn${preset === 'header' ? ' is-active' : ''}`} onClick={() => setPreset('header')}>{t('preview.nifti.presetHeader')}</button>
                                        )}
                                    </div>
                                    <label className={`vw-row ${styles.levelRow}`}>
                                        <span className={styles.windowLabel}>{t('preview.nifti.level')}</span>
                                        <input
                                            type="range" min={stats.min} max={stats.max} step={sliderStep} value={level}
                                            onChange={e => setLevelWidth(+e.target.value, winWidth)}
                                            className={styles.windowSlider}
                                        />
                                        <span className="vw-row-count">{formatValue(level)}</span>
                                    </label>
                                    <label className={`vw-row ${styles.widthRow}`}>
                                        <span className={styles.windowLabel}>{t('preview.nifti.width')}</span>
                                        <input
                                            type="range" min={sliderStep} max={range * 2} step={sliderStep} value={Math.max(sliderStep, winWidth)}
                                            onChange={e => setLevelWidth(level, +e.target.value)}
                                            className={styles.windowSlider}
                                        />
                                        <span className="vw-row-count">{formatValue(winWidth)}</span>
                                    </label>
                                    <div className="vw-note">
                                        {t('preview.nifti.rangeNote', { min: formatValue(stats.min), max: formatValue(stats.max) })}
                                        {' '}{t('preview.nifti.windowHint')}
                                    </div>
                                </>
                            )}

                            <div className="vw-section">{t('preview.nifti.position')}</div>
                            {readoutPanel}

                            <div className="vw-section">{t('preview.nifti.header')}</div>
                            <div className="vw-kv">
                                <span className="vw-kv-key">{t('preview.nifti.format')}</span>
                                <span className="vw-kv-value">{loaded.med ? loaded.med.format : `NIfTI-${h.version}`} · {h.littleEndian ? t('preview.nifti.littleEndian') : t('preview.nifti.bigEndian')}</span>
                                <span className="vw-kv-key">{t('preview.nifti.dims')}</span>
                                <span className="vw-kv-value">{dimText}</span>
                                <span className="vw-kv-key">{t('preview.nifti.voxelSize')}</span>
                                <span className="vw-kv-value">{[1, 2, 3].map(i => fmtNum(h.pixdim[i])).join(' × ')} {unit}</span>
                                {vol!.nvol > 1 && h.pixdim[4] > 0 && (
                                    <>
                                        <span className="vw-kv-key">{t('preview.nifti.timeStep')}</span>
                                        <span className="vw-kv-value">{fmtNum(h.pixdim[4])} {tunit}</span>
                                    </>
                                )}
                                <span className="vw-kv-key">{t('preview.nifti.datatype')}</span>
                                <span className="vw-kv-value">{h.datatypeName} ({h.bitpix} bit)</span>
                                <span className="vw-kv-key">{t('preview.nifti.scaling')}</span>
                                <span className="vw-kv-value">{vol!.slope === 1 && vol!.inter === 0 ? t('preview.nifti.none') : `× ${fmtNum(vol!.slope)} + ${fmtNum(vol!.inter)}`}</span>
                                {h.calMax > h.calMin && (
                                    <>
                                        <span className="vw-kv-key">cal_min / max</span>
                                        <span className="vw-kv-value">{fmtNum(h.calMin)} / {fmtNum(h.calMax)}</span>
                                    </>
                                )}
                                {loaded.med ? loaded.med.info.map(([k, v]) => (
                                    <React.Fragment key={k}><span className="vw-kv-key">{k}</span><span className="vw-kv-value">{v}</span></React.Fragment>
                                )) : (
                                    <>
                                        <span className="vw-kv-key">qform</span>
                                        <span className="vw-kv-value">{h.qformCode} {XFORM_NAMES[h.qformCode] ?? ''}</span>
                                        <span className="vw-kv-key">sform</span>
                                        <span className="vw-kv-value">{h.sformCode} {XFORM_NAMES[h.sformCode] ?? ''}</span>
                                    </>
                                )}
                                <span className="vw-kv-key">{t('preview.nifti.orientation')}</span>
                                <span className="vw-kv-value">
                                    {loaded.orient.code} · {loaded.source === 'sform' ? (loaded.med ? t('preview.nifti.sourceHeader') : 'sform') : loaded.source === 'qform' ? 'qform' : t('preview.nifti.sourcePixdim')}
                                </span>
                                {h.intentCode !== 0 && (
                                    <>
                                        <span className="vw-kv-key">{t('preview.nifti.intent')}</span>
                                        <span className="vw-kv-value">{h.intentCode} {INTENT_NAMES[h.intentCode] ?? ''}{h.intentName ? ` · ${h.intentName}` : ''}</span>
                                    </>
                                )}
                                {h.descrip && (
                                    <>
                                        <span className="vw-kv-key">{t('preview.nifti.descrip')}</span>
                                        <span className="vw-kv-value">{h.descrip}</span>
                                    </>
                                )}
                            </div>
                            {loaded.orient.obliqueDeg > 1 && (
                                <div className="vw-note">{t('preview.nifti.oblique', { deg: loaded.orient.obliqueDeg.toFixed(1) })}</div>
                            )}
                            {vol!.converted && <div className="vw-note">{t('preview.nifti.convertedNote')}</div>}
                            {geoms && Math.max(...VIEWS.map(v => sliceStride(geoms[v]))) > 1 && (
                                <div className="vw-note">{t('preview.nifti.strided', { stride: Math.max(...VIEWS.map(v => sliceStride(geoms[v]))) })}</div>
                            )}

                            <div className="vw-section">{t('preview.nifti.affine')}</div>
                            <div className={styles.affineMatrix}>
                                {loaded.affine.flatMap((row, r) => row.map((x, c) => <span key={`${r}-${c}`}>{x.toFixed(3)}</span>))}
                                {[0, 0, 0, 1].map((x, c) => <span key={`w-${c}`} className={styles.affineFixedCell}>{x.toFixed(3)}</span>)}
                            </div>
                        </ViewerPanel>
                    </>
                )}
            </div>
        </div>
    );
};

export default NiftiPreview;
