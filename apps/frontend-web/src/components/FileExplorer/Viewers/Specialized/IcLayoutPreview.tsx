import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import * as THREE from 'three';
import type { OrbitControls as OrbitControlsType } from 'three/examples/jsm/controls/OrbitControls.js';
import { Box, CircuitBoard, Maximize2, PanelRight, RotateCcw } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { useCanvasViewport, type Viewport2D } from '../Common/useCanvasViewport';
import { NARROW_BREAKPOINT, useElementWidth, usePanelOpen } from '../Common/useElementWidth';
import { STAGE, hexToInt } from '../Common/viewerPalette';
import StatusPane from '../../../common/StatusPane';
import {
    bboxGDS, bucketShapes, buildLayers, flattenGDS, parseGDS, pickDefaultTop, topCells,
    type FlatShape, type GdsLayerInfo, type GdsLibrary,
} from './ic/gdsParser';
import { drawLayout } from './ic/icDraw';
import { buildLayerMeshes, defaultStack, disposeMeshes, type StackEntry } from './ic/gdsThree';
import { apiFetch } from '../../../../lib/api';

// GDSII layout viewer: 2D layout tab (canvas) + 3D extrusion tab (three.js,
// OrbitControls so the mouse mapping matches the other 3D previews:
// left drag = rotate, right drag = pan, wheel = zoom, two fingers = pinch/pan).

interface IcLayoutPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
    compact?: boolean;
}

type Tab = 'layout' | '3d';

interface LoadedGds {
    lib: GdsLibrary;
    top: string;
    flat: FlatShape[];
    /** The hierarchy was cut short by a flattening limit (gdsParser.ts). */
    truncated: boolean;
    layers: Map<string, GdsLayerInfo>;
    buckets: Map<string, FlatShape[]>;
}

type ViewPreset = 'iso' | 'top' | 'bottom' | 'front' | 'back' | 'left' | 'right';
/* eye = target + d * (cosφcosθ, cosφsinθ, sinφ) */
const VIEWS: Record<ViewPreset, [number, number]> = {
    iso: [-0.95, 0.6], top: [-Math.PI / 2, Math.PI / 2 - 0.002], bottom: [-Math.PI / 2, -Math.PI / 2 + 0.002],
    front: [-Math.PI / 2, 0.001], back: [Math.PI / 2, 0.001], left: [Math.PI, 0.001], right: [0, 0.001],
};

const IcLayoutPreview: React.FC<IcLayoutPreviewProps> = ({ fileUuid, filename, shareToken, compact = false }) => {
    const { t } = useTranslation();
    const [tab, setTab] = useState<Tab>('layout');
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [gds, setGds] = useState<LoadedGds | null>(null);
    const [layerVersion, setLayerVersion] = useState(0);
    const rootRef = useRef<HTMLDivElement>(null);
    const width = useElementWidth(rootRef);
    const narrow = width > 0 && width < NARROW_BREAKPOINT;
    const panel = usePanelOpen(narrow, compact);
    const [status, setStatus] = useState<{ x: number; y: number; k: number } | null>(null);

    // 3D state
    const [stack, setStack] = useState<Map<string, StackEntry>>(new Map());
    const [exag, setExag] = useState(4);
    const [ortho, setOrtho] = useState(false);
    const [shadow, setShadow] = useState(true);
    const [meshInfo, setMeshInfo] = useState<{ triangles: number; clipped: boolean } | null>(null);
    const [glError, setGlError] = useState<string | null>(null);

    const gdsRef = useRef<LoadedGds | null>(null);

    // ───────────────────────── 2D layout ─────────────────────────
    const { canvasRef, viewRef, fit, requestDraw, zoomCenter } = useCanvasViewport({
        yUp: true,
        draw: useCallback((ctx: CanvasRenderingContext2D, v: Viewport2D) => {
            const g = gdsRef.current;
            drawLayout(ctx, v, g ? { layers: g.layers, buckets: g.buckets } : null);
        }, []),
        onViewChange: useCallback((v: Viewport2D) => {
            const g = gdsRef.current;
            if (!g || !v.mouse) { setStatus(s => (s ? null : s)); return; }
            const u = g.lib.dbu * 1e6;
            setStatus({ x: v.mouse[0] * u, y: v.mouse[1] * u, k: v.k });
        }, []),
    });

    const applyTop = useCallback((lib: GdsLibrary, top: string, prevLayers?: Map<string, GdsLayerInfo>) => {
        const { shapes: flat, truncated } = flattenGDS(lib, top);
        const layers = buildLayers(flat, prevLayers);
        const buckets = bucketShapes(flat);
        const next: LoadedGds = { lib, top, flat, truncated, layers, buckets };
        gdsRef.current = next;
        setGds(next);
        setStack(prev => defaultStack(layers, prev));
        viewRef.current.touched = false;
        fit(bboxGDS(flat));
    }, [fit, viewRef]);

    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setError(null);
        setGds(null);
        gdsRef.current = null;
        (async () => {
            try {
                const res = await apiFetch(buildContentUrl(fileUuid, shareToken));
                const buf = await res.arrayBuffer();
                if (cancelled) return;
                const lib = parseGDS(buf);
                const top = pickDefaultTop(lib);
                if (!top) throw new Error('NO_CELLS');
                applyTop(lib, top);
                setLoading(false);
            } catch (e) {
                if (cancelled) return;
                setError(e instanceof Error ? e.message : String(e));
                setLoading(false);
            }
        })();
        return () => { cancelled = true; };
    }, [fileUuid, shareToken, applyTop]);

    useEffect(() => {
        if (tab === 'layout') requestAnimationFrame(() => { requestDraw(); });
    }, [tab, requestDraw]);

    const toggleLayer = (key: string) => {
        const g = gdsRef.current;
        if (!g) return;
        const L = g.layers.get(key);
        if (!L) return;
        L.on = !L.on;
        setLayerVersion(v => v + 1);
        requestDraw();
    };
    const setAllLayers = (on: boolean) => {
        const g = gdsRef.current;
        if (!g) return;
        for (const [, L] of g.layers) L.on = on;
        setLayerVersion(v => v + 1);
        requestDraw();
    };

    // ───────────────────────── 3D ─────────────────────────
    const threeHostRef = useRef<HTMLDivElement>(null);
    const threeRef = useRef<{
        renderer: THREE.WebGLRenderer;
        scene: THREE.Scene;
        pcam: THREE.PerspectiveCamera;
        ocam: THREE.OrthographicCamera;
        controls: OrbitControlsType | null;
        group: THREE.Group;
        floor: THREE.Mesh;
        key: THREE.DirectionalLight;
        grid: THREE.GridHelper | null;
        meshes: THREE.Mesh[];
        bbox: [number, number, number, number] | null;
        zMax: number;
        frame: number;
        target: THREE.Vector3;
        distance: number;
        ready: boolean;
    } | null>(null);
    const orthoRef = useRef(ortho);
    useEffect(() => { orthoRef.current = ortho; }, [ortho]);

    const applyOrthoFrustum = useCallback(() => {
        const s = threeRef.current;
        if (!s) return;
        const host = threeHostRef.current;
        const asp = host ? Math.max(host.clientWidth, 1) / Math.max(host.clientHeight, 1) : 1;
        const hh = s.distance * 0.5;
        s.ocam.left = -hh * asp; s.ocam.right = hh * asp; s.ocam.top = hh; s.ocam.bottom = -hh;
        s.ocam.near = -s.distance * 10 - 1000; s.ocam.far = s.distance * 10 + 1000;
        s.ocam.updateProjectionMatrix();
    }, []);

    const attachControls = useCallback(async () => {
        const s = threeRef.current;
        if (!s) return;
        const { OrbitControls } = await import('three/examples/jsm/controls/OrbitControls.js');
        const cur = threeRef.current;
        if (!cur || cur !== s) return;
        if (s.controls) s.controls.dispose();
        const cam = orthoRef.current ? s.ocam : s.pcam;
        const controls = new OrbitControls(cam, s.renderer.domElement);
        controls.enableDamping = true;
        controls.dampingFactor = 0.08;
        controls.rotateSpeed = 0.8;
        controls.zoomSpeed = 1.2;
        controls.panSpeed = 0.9;
        controls.screenSpacePanning = true;
        controls.target.copy(s.target);
        controls.update();
        s.controls = controls;
    }, []);

    const placeCamera = useCallback((theta: number, phi: number) => {
        const s = threeRef.current;
        if (!s) return;
        const cp = Math.cos(phi), sp = Math.sin(phi);
        const pos = new THREE.Vector3(
            s.target.x + s.distance * cp * Math.cos(theta),
            s.target.y + s.distance * cp * Math.sin(theta),
            s.target.z + s.distance * sp,
        );
        for (const cam of [s.pcam, s.ocam]) {
            cam.position.copy(pos);
            cam.up.set(0, 0, 1);
            cam.lookAt(s.target);
        }
        s.ocam.zoom = 1;
        applyOrthoFrustum();
        if (s.controls) { s.controls.target.copy(s.target); s.controls.update(); }
    }, [applyOrthoFrustum]);

    const fit3d = useCallback((preset?: ViewPreset) => {
        const s = threeRef.current;
        const g = gdsRef.current;
        if (!s || !g) return;
        const u = g.lib.dbu * 1e6;
        const raw = bboxGDS(g.flat);
        const b = s.bbox || [raw[0] * u, raw[1] * u, raw[2] * u, raw[3] * u];
        s.target.set((b[0] + b[2]) / 2, (b[1] + b[3]) / 2, s.zMax / 2);
        s.distance = Math.max(b[2] - b[0], b[3] - b[1], 1) * 1.25;
        s.pcam.near = Math.max(s.distance * 0.002, 0.02);
        s.pcam.far = s.distance * 8 + 2000;
        s.pcam.updateProjectionMatrix();
        let th = -0.95, ph = 0.6;
        if (preset) [th, ph] = VIEWS[preset];
        else if (s.controls) {
            // keep the current viewing direction, only refit distance/target
            const cam = orthoRef.current ? s.ocam : s.pcam;
            const dir = cam.position.clone().sub(s.controls.target);
            if (dir.lengthSq() > 1e-9) {
                dir.normalize();
                th = Math.atan2(dir.y, dir.x);
                ph = Math.asin(Math.max(-1, Math.min(1, dir.z)));
            }
        }
        placeCamera(th, ph);
    }, [placeCamera]);

    const rebuildMeshes = useCallback(() => {
        const s = threeRef.current;
        const g = gdsRef.current;
        if (!s || !g) return;
        for (const m of s.meshes) s.group.remove(m);
        disposeMeshes(s.meshes);
        if (s.grid) { s.scene.remove(s.grid); s.grid.geometry.dispose(); (s.grid.material as THREE.Material).dispose(); s.grid = null; }
        const built = buildLayerMeshes(g.layers, g.buckets, stack, g.lib.dbu * 1e6, exag);
        for (const m of built.meshes) s.group.add(m);
        s.meshes = built.meshes;
        s.bbox = built.bbox;
        s.zMax = built.zMax;
        setMeshInfo({ triangles: Math.round(built.triangles), clipped: built.clipped });

        const b = built.bbox || [-10, -10, 10, 10];
        const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2, r = Math.max(b[2] - b[0], b[3] - b[1], 1);
        s.floor.position.set(cx, cy, -0.05 * exag);
        s.floor.scale.set(r * 3, r * 3, 1);
        // The floor grid is scene furniture rather than part of the layout, so
        // it takes the shared pair from `viewerPalette` instead of a sixth
        // hand-picked one. A THREE.Color cannot read a custom property, which
        // is why those constants exist at all.
        const grid = new THREE.GridHelper(r * 2, 24, hexToInt(STAGE.gridMajor), hexToInt(STAGE.gridMinor));
        grid.rotation.x = Math.PI / 2;
        grid.position.set(cx, cy, -0.048 * exag);
        s.scene.add(grid);
        s.grid = grid;
        s.key.position.set(cx + r * 0.5, cy - r * 0.7, r * 0.85 + 10 * exag);
        s.key.target.position.set(cx, cy, 0);
        const sc = s.key.shadow.camera;
        sc.left = -r * 0.95; sc.right = r * 0.95; sc.top = r * 0.95; sc.bottom = -r * 0.95;
        sc.near = 0.5; sc.far = r * 4 + 400; sc.updateProjectionMatrix();
    }, [stack, exag]);

    // Create / destroy the WebGL scene when the 3D tab is shown.
    useEffect(() => {
        if (tab !== '3d') return;
        const host = threeHostRef.current;
        if (!host) return;
        let renderer: THREE.WebGLRenderer;
        try {
            renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
        } catch {
            setGlError(t('preview.ic.webglUnavailable'));
            return;
        }
        setGlError(null);
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        renderer.setSize(Math.max(host.clientWidth, 1), Math.max(host.clientHeight, 1));
        // The same ground `.vw-stage` paints behind the 2D canvas, so switching
        // tabs does not switch floors. Fixed in every theme for the reason the
        // whole `--on-media-*` family is: the model is judged against a constant.
        renderer.setClearColor(hexToInt(STAGE.ground), 1);
        renderer.shadowMap.enabled = true;
        renderer.shadowMap.type = THREE.PCFShadowMap;
        host.appendChild(renderer.domElement);

        const scene = new THREE.Scene();
        const pcam = new THREE.PerspectiveCamera(48, Math.max(host.clientWidth, 1) / Math.max(host.clientHeight, 1), 0.05, 10000);
        const ocam = new THREE.OrthographicCamera(-1, 1, 1, -1, -10000, 10000);
        pcam.up.set(0, 0, 1);
        ocam.up.set(0, 0, 1);
        // Lighting and the floor material below are the look of the rendered
        // model itself — a sky/ground bounce, a warm key, a cool fill — so they
        // are drawing data and do not follow the app's theme.
        scene.add(new THREE.HemisphereLight(0x9fb8d8, 0x0d1016, 0.78));
        const key = new THREE.DirectionalLight(0xfff2e0, 2.1);
        key.castShadow = true;
        key.shadow.mapSize.set(2048, 2048);
        key.shadow.bias = -0.0012;
        scene.add(key);
        scene.add(key.target);
        const fill = new THREE.DirectionalLight(0x86a8ff, 0.5);
        fill.position.set(-0.7, 0.9, 0.5);
        scene.add(fill);
        const group = new THREE.Group();
        scene.add(group);
        const floor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial({ color: 0x141922, roughness: 0.96, metalness: 0 }));
        floor.receiveShadow = true;
        scene.add(floor);

        const state = {
            renderer, scene, pcam, ocam, controls: null as OrbitControlsType | null, group, floor, key, grid: null as THREE.GridHelper | null,
            meshes: [] as THREE.Mesh[], bbox: null as [number, number, number, number] | null, zMax: 0, frame: 0,
            target: new THREE.Vector3(), distance: 100, ready: true,
        };
        threeRef.current = state;

        const onResize = () => {
            const w = Math.max(host.clientWidth, 1), h = Math.max(host.clientHeight, 1);
            renderer.setSize(w, h);
            pcam.aspect = w / h;
            pcam.updateProjectionMatrix();
            applyOrthoFrustum();
        };
        const ro = new ResizeObserver(onResize);
        ro.observe(host);

        const animate = () => {
            state.frame = requestAnimationFrame(animate);
            state.controls?.update();
            renderer.render(scene, orthoRef.current ? ocam : pcam);
        };
        animate();

        let disposed = false;
        (async () => {
            await attachControls();
            if (disposed) return;
            rebuildMeshes();
            fit3d('iso');
        })();

        return () => {
            disposed = true;
            ro.disconnect();
            cancelAnimationFrame(state.frame);
            state.controls?.dispose();
            disposeMeshes(state.meshes);
            if (state.grid) { state.grid.geometry.dispose(); (state.grid.material as THREE.Material).dispose(); }
            floor.geometry.dispose();
            (floor.material as THREE.Material).dispose();
            renderer.dispose();
            if (renderer.domElement.parentNode === host) host.removeChild(renderer.domElement);
            threeRef.current = null;
        };
        // Scene lifetime is tied to the tab only; content updates are separate effects.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tab, fileUuid]);

    // A new file while the 3D tab is open: reframe once its stack is in place.
    useEffect(() => {
        if (tab === '3d' && threeRef.current?.controls) requestAnimationFrame(() => fit3d('iso'));
    }, [gds?.lib, tab, fit3d]);

    // Rebuild geometry when stack / exaggeration / layer colors change.
    useEffect(() => {
        if (tab !== '3d' || !threeRef.current?.controls) return;
        rebuildMeshes();
    }, [tab, rebuildMeshes, layerVersion]);

    // Projection toggle: swap camera on the controls.
    useEffect(() => {
        const s = threeRef.current;
        if (!s || tab !== '3d' || !s.controls) return;
        const from = ortho ? s.pcam : s.ocam;
        const to = ortho ? s.ocam : s.pcam;
        to.position.copy(from.position);
        to.up.copy(from.up);
        to.lookAt(s.controls.target);
        s.ocam.zoom = 1;
        applyOrthoFrustum();
        void attachControls();
    }, [ortho, tab, attachControls, applyOrthoFrustum]);

    useEffect(() => {
        const s = threeRef.current;
        if (!s) return;
        s.renderer.shadowMap.enabled = shadow;
        for (const m of s.meshes) (m.material as THREE.Material).needsUpdate = true;
    }, [shadow, meshInfo]);

    const updateStack = (key: string, patch: Partial<StackEntry>) => {
        setStack(prev => {
            const next = new Map(prev);
            const cur = next.get(key) || { z: 0, t: 0.3, on: true };
            next.set(key, { ...cur, ...patch });
            return next;
        });
    };

    const resetStack = () => {
        const g = gdsRef.current;
        if (!g) return;
        setStack(defaultStack(g.layers));
        setExag(4);
        setOrtho(false);
        requestAnimationFrame(() => fit3d('iso'));
    };

    const fitCurrent = () => {
        if (tab === 'layout') { const g = gdsRef.current; if (g) { viewRef.current.touched = false; fit(bboxGDS(g.flat)); } }
        else fit3d();
    };

    const tops = useMemo(() => (gds ? new Set(topCells(gds.lib)) : new Set<string>()), [gds]);
    const dbuMicrons = gds ? gds.lib.dbu * 1e6 : 0;

    const tabItems = [
        { key: 'layout' as Tab, label: t('preview.ic.layout') },
        { key: '3d' as Tab, label: t('preview.ic.threeD') },
    ];

    return (
        <div ref={rootRef} className="vw-shell" style={{ minHeight: compact ? '250px' : '400px' }}>
            {!compact && (
                <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                    <CircuitBoard size={15} />
                    <span className="vw-bar-title">{filename}</span>
                    {gds && !narrow && (
                        <span className="vw-bar-note ui-text-ellipsis">
                            {gds.lib.name} · {t('preview.ic.cellLabel')} {gds.top}
                        </span>
                    )}
                    <div className="vw-bar-tabs">
                        <ViewModeTabs active={tab} items={tabItems} onChange={setTab} stretch={narrow} />
                    </div>
                    <div className="vw-bar-actions">
                    <button onClick={fitCurrent} title={t('preview.fitToScreen')} className="ui-tab-btn">
                        <Maximize2 size={13} />{!narrow && <> {t('preview.fitToScreen')}</>}
                    </button>
                    <button onClick={panel.toggle} title={t('preview.ic.togglePanel')} className={`ui-tab-btn${panel.open ? ' is-active' : ''}`}>
                        <PanelRight size={13} />
                    </button>
                    </div>
                </div>
            )}

            <div style={{ flex: 1, display: 'flex', minHeight: 0, position: 'relative' }}>
                {/* Both tabs paint the layout in the GDS layers' own colours, so
                    this rectangle is a media stage: its ground stays fixed
                    across themes, and so does everything floating on it. */}
                <div className="vw-stage">
                    <canvas
                        ref={canvasRef}
                        style={{ width: '100%', height: '100%', display: tab === 'layout' ? 'block' : 'none', cursor: 'grab', touchAction: 'none' }}
                    />
                    <div
                        ref={threeHostRef}
                        style={{ width: '100%', height: '100%', display: tab === '3d' ? 'block' : 'none', cursor: 'grab', overflow: 'hidden' }}
                    />

                    {loading && <StatusPane tone="loading" overlay onMedia>{t('preview.ic.parsingGds')}</StatusPane>}
                    {error && <StatusPane tone="error" overlay onMedia>{error === 'NO_CELLS' ? t('preview.ic.noCells') : error}</StatusPane>}
                    {tab === '3d' && glError && (
                        <StatusPane overlay filled={false} stacked padded icon={<Box size={28} />}>{glError}</StatusPane>
                    )}

                    {!loading && !error && gds && !compact && !narrow && (
                        <div className="vw-plate vw-plate--bottom-left vw-plate-dim" style={{ pointerEvents: 'none' }}>
                            {tab === 'layout' ? (
                                <>
                                    <span>{t('preview.ic.shapes', { count: gds.flat.length })}</span>
                                    {gds.truncated && <span className="vw-plate-warning">{t('preview.ic.clipped')}</span>}
                                    {status && <span>X {status.x.toFixed(3)} µm</span>}
                                    {status && <span>Y {status.y.toFixed(3)} µm</span>}
                                    {status && <span>{t('preview.ic.zoom')} {status.k.toPrecision(3)}</span>}
                                </>
                            ) : (
                                <>
                                    <span>{t('preview.ic.exaggeration')} ×{exag}</span>
                                    {meshInfo && <span>{t('preview.ic.triangles', { count: meshInfo.triangles })}</span>}
                                    {/* Fixed amber: this warning sits on the plate
                                        over the model, and there is no on-media
                                        warning token — `--warning` inverts to a
                                        dark brown that a dark plate swallows. */}
                                    {meshInfo?.clipped && <span className="vw-plate-warning">{t('preview.ic.clipped')}</span>}
                                </>
                            )}
                        </div>
                    )}
                    {!loading && !error && !narrow && (
                        <div className="vw-plate vw-plate--bottom-right vw-hint">
                            {tab === 'layout' ? t('preview.ic.panZoomHint') : t('preview.ic.orbitHint')}
                        </div>
                    )}
                    {!compact && tab === 'layout' && !loading && !error && (
                        <div className="vw-plate" style={{ position: 'absolute', bottom: '40px', right: '12px', flexDirection: 'column', padding: 'var(--space-2)' }}>
                            <button onClick={() => zoomCenter(1.3)} title={t('preview.zoomIn')} className="vw-media-btn" style={{ width: '30px', height: '30px' }}>+</button>
                            <button onClick={() => zoomCenter(1 / 1.3)} title={t('preview.zoomOut')} className="vw-media-btn" style={{ width: '30px', height: '30px' }}>−</button>
                        </div>
                    )}
                    {compact && !loading && !error && (
                        <div className="vw-plate" style={{ position: 'absolute', top: '10px', right: '10px', padding: 'var(--space-2)' }}>
                            <button onClick={fitCurrent} title={t('preview.fitToScreen')} className="vw-media-btn">
                                <RotateCcw size={13} />
                            </button>
                        </div>
                    )}
                </div>

                {panel.open && gds && (
                    <>
                    {narrow && <div className="vw-scrim" onClick={panel.close} />}
                    <aside className={narrow ? 'vw-panel vw-panel--drawer vw-scroll' : 'vw-panel vw-scroll'}>
                        {tab === 'layout' ? (
                            <>
                                <div className="vw-section">{t('preview.ic.cells')}<span style={{ flex: 1 }} /><span>{gds.lib.cells.size}</span></div>
                                {gds.lib.order.filter(n => !n.startsWith('$$$')).map(name => (
                                    <div
                                        key={name}
                                        className={`vw-row${name === gds.top ? ' is-active' : ''}`}
                                        onClick={() => applyTop(gds.lib, name, gds.layers)}
                                    >
                                        <span className="vw-row-name">
                                            {name}
                                            {tops.has(name) && <span style={{ marginLeft: 'var(--space-3)', fontSize: 'var(--text-1)', color: 'var(--text-muted)', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-1)', padding: '0 var(--space-2)' }}>top</span>}
                                        </span>
                                        <span className="vw-row-count">{gds.lib.cells.get(name)?.elements.length ?? 0}</span>
                                    </div>
                                ))}

                                <div className="vw-section">{t('preview.ic.layers')}<span style={{ flex: 1 }} /><span>{gds.layers.size}</span></div>
                                {[...gds.layers.values()].map(L => (
                                    <div key={L.key} className={`vw-row${L.on ? '' : ' is-off'}`} onClick={() => toggleLayer(L.key)}>
                                        {/* The layer's own colour, as the layout is painted. */}
                                        <span className="vw-swatch" style={{ background: L.color }} />
                                        <span className="vw-row-name">{L.layer} / {L.dt}</span>
                                        <span className="vw-row-count">{L.n}</span>
                                    </div>
                                ))}
                                <div style={{ display: 'flex', gap: 'var(--space-3)', marginTop: 'var(--space-4)', padding: '0 var(--space-2)' }}>
                                    <button className="ui-tab-btn" onClick={() => setAllLayers(true)}>{t('preview.ic.showAll')}</button>
                                    <button className="ui-tab-btn" onClick={() => setAllLayers(false)}>{t('preview.ic.hideAll')}</button>
                                </div>

                                <div className="vw-section">{t('preview.ic.info')}</div>
                                <div className="vw-note">
                                    <div>{t('preview.ic.library')}: <span style={{ color: 'var(--text-primary)' }}>{gds.lib.name}</span></div>
                                    <div>1 DB unit = {dbuMicrons.toPrecision(4)} µm</div>
                                    <div>{t('preview.ic.cellCount', { cells: gds.lib.cells.size, shapes: gds.flat.length })}</div>
                                </div>
                            </>
                        ) : (
                            <>
                                <div className="vw-section">{t('preview.ic.viewpoint')}</div>
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)', padding: '0 var(--space-2)' }}>
                                    {(Object.keys(VIEWS) as ViewPreset[]).map(k => (
                                        <button key={k} className="ui-tab-btn" onClick={() => fit3d(k)}>{t(`preview.ic.view_${k}`)}</button>
                                    ))}
                                </div>
                                <label className="vw-row">
                                    <input type="checkbox" checked={ortho} onChange={e => setOrtho(e.target.checked)} style={{ accentColor: 'var(--accent-primary)' }} />
                                    {t('preview.ic.orthographic')}
                                </label>
                                <label className="vw-row">
                                    <input type="checkbox" checked={shadow} onChange={e => setShadow(e.target.checked)} style={{ accentColor: 'var(--accent-primary)' }} />
                                    {t('preview.ic.shadows')}
                                </label>

                                <div className="vw-section">{t('preview.ic.exaggeration')}<span style={{ flex: 1 }} /><span>×{exag}</span></div>
                                <div style={{ padding: '0 var(--space-3)' }}>
                                    <input type="range" min={1} max={20} step={0.5} value={exag} onChange={e => setExag(+e.target.value)} style={{ width: '100%', accentColor: 'var(--accent-primary)' }} />
                                </div>

                                <div className="vw-section">{t('preview.ic.layerStack')} <span style={{ textTransform: 'none' }}>[µm]</span></div>
                                <div style={{ display: 'flex', gap: 'var(--space-3)', padding: '0 var(--space-3) var(--space-1)', color: 'var(--text-muted)', fontSize: 'var(--text-1)' }}>
                                    <span style={{ flex: 1 }}>layer / dt</span>
                                    <span style={{ width: '54px', textAlign: 'right' }}>{t('preview.ic.bottomZ')}</span>
                                    <span style={{ width: '54px', textAlign: 'right' }}>{t('preview.ic.thickness')}</span>
                                </div>
                                {[...gds.layers.values()].map(L => {
                                    const st = stack.get(L.key) || { z: 0, t: 0.3, on: true };
                                    return (
                                        <div key={L.key} className={`vw-row${st.on ? '' : ' is-off'}`} style={{ cursor: 'default' }}>
                                            {/* The layer's own colour, as the model is extruded. */}
                                            <span className="vw-swatch" style={{ background: L.color, cursor: 'pointer' }} onClick={() => updateStack(L.key, { on: !st.on })} />
                                            <span className="vw-row-name" style={{ cursor: 'pointer' }} onClick={() => updateStack(L.key, { on: !st.on })}>{L.key}</span>
                                            <input type="number" step={0.05} value={st.z} className="vw-field vw-field--numeric" onChange={e => updateStack(L.key, { z: +e.target.value || 0 })} />
                                            <input type="number" step={0.05} min={0.01} value={st.t} className="vw-field vw-field--numeric" onChange={e => updateStack(L.key, { t: Math.max(0.01, +e.target.value || 0.01) })} />
                                        </div>
                                    );
                                })}
                                <div style={{ display: 'flex', gap: 'var(--space-3)', marginTop: 'var(--space-4)', padding: '0 var(--space-2)' }}>
                                    <button className="ui-tab-btn" onClick={resetStack}><RotateCcw size={12} /> {t('preview.ic.resetDefaults')}</button>
                                    <button className="ui-tab-btn" onClick={() => fit3d()}><Maximize2 size={12} /> {t('preview.fitToScreen')}</button>
                                </div>
                                <div className="vw-note" style={{ marginTop: 'var(--space-4)' }}>{t('preview.ic.stackNote')}</div>
                            </>
                        )}
                    </aside>
                    </>
                )}
            </div>
        </div>
    );
};

export default IcLayoutPreview;
