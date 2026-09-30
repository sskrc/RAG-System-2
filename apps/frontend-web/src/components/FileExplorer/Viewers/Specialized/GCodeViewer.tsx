import React, { useEffect, useRef, useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Layers, Printer } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';
import { STAGE, hexToInt } from '../Common/viewerPalette';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';
import { parseGCode, type GCodeLayer } from './gcode/parseGCode';

interface GCodeViewerProps {
    fileUuid: string;
    filename: string;
    compact?: boolean;
    shareToken?: string;
    shareSubPath?: string;
}

const GCodeViewer: React.FC<GCodeViewerProps> = ({ fileUuid, filename, compact = false, shareToken, shareSubPath }) => {
    const { t } = useTranslation();
    const containerRef = useRef<HTMLDivElement>(null);
    const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
    const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
    const controlsRef = useRef<OrbitControls | null>(null);
    const sceneRef = useRef<THREE.Scene | null>(null);
    const frameRef = useRef<number>(0);
    // One LineSegments per move type for the whole print; the layer slider
    // only moves their draw ranges (PA-191).
    const extrusionLinesRef = useRef<THREE.LineSegments | null>(null);
    const travelLinesRef = useRef<THREE.LineSegments | null>(null);
    const layersRef = useRef<GCodeLayer[]>([]);
    const showTravelRef = useRef(false);

    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [totalLayers, setTotalLayers] = useState(0);
    const [visibleLayer, setVisibleLayer] = useState(0);
    const [showTravel, setShowTravel] = useState(false);

    const applyVisibility = useCallback((maxLayer: number, travel: boolean) => {
        const layer = layersRef.current[Math.min(maxLayer, layersRef.current.length - 1)];
        if (!layer) return;
        extrusionLinesRef.current?.geometry.setDrawRange(0, layer.extrusionEnd);
        const travelLines = travelLinesRef.current;
        if (travelLines) {
            travelLines.geometry.setDrawRange(0, layer.travelEnd);
            travelLines.visible = travel;
        }
    }, []);

    useEffect(() => {
        const container = containerRef.current;
        if (!container) return;
        let cancelled = false;

        // Reset refs for clean state (handles React Strict Mode double-mount)
        extrusionLinesRef.current = null;
        travelLinesRef.current = null;
        layersRef.current = [];

        const scene = new THREE.Scene();
        // The same neutral floor `.vw-stage` paints behind the canvas, so the
        // WebGL clear color and the element around it stay in step. Fixed in
        // both themes for the reason the token family exists: a print is judged
        // against a constant ground, not against the chrome of the week.
        scene.background = new THREE.Color(hexToInt(STAGE.ground));
        sceneRef.current = scene;

        const camera = new THREE.PerspectiveCamera(45, container.clientWidth / container.clientHeight, 0.1, 5000);
        cameraRef.current = camera;

        const renderer = new THREE.WebGLRenderer({ antialias: true });
        renderer.setSize(container.clientWidth, container.clientHeight);
        renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        container.appendChild(renderer.domElement);
        rendererRef.current = renderer;

        const controls = new OrbitControls(camera, renderer.domElement);
        controls.enableDamping = true;
        controls.dampingFactor = 0.1;
        controls.rotateSpeed = 0.8;
        controls.zoomSpeed = 1.5;
        controlsRef.current = controls;

        // Lighting
        const ambientLight = new THREE.AmbientLight(0xffffff, 0.8);
        scene.add(ambientLight);

        // Grid - build plate grid. Furniture drawn into the scene rather than
        // anything the file says, so it takes the shared STAGE pair the other
        // three-dimensional viewers use instead of a fourth hand-picked one.
        const gridHelper = new THREE.GridHelper(250, 25, hexToInt(STAGE.gridMajor), hexToInt(STAGE.gridMinor));
        scene.add(gridHelper);

        // Load and parse gcode
    const resolveUrl = () => {
        return buildContentUrl(fileUuid, shareToken);
    };
        const url = resolveUrl();
        apiFetch(url)
            .then(r => {
                return r.text();
            })
            .then(text => {
                if (cancelled) return;

                const { extrusion, travel, layers, bounds } = parseGCode(text);
                if (layers.length === 0 || !bounds) {
                    setError(t('preview.specialized.gcodeNoLayers'));
                    setLoading(false);
                    return;
                }

                // Color gradient for layers (blue -> cyan -> green -> yellow -> red).
                // Drawing data, not chrome: the ramp encodes how high up the
                // print a layer sits, the way a contour map encodes elevation.
                // It is deliberately left as literals and does not follow the
                // theme - the extruded shape is the file speaking.
                const colorStops = [
                    new THREE.Color(0x3b82f6), // blue
                    new THREE.Color(0x06b6d4), // cyan
                    new THREE.Color(0x22c55e), // green
                    new THREE.Color(0xeab308), // yellow
                    new THREE.Color(0xef4444), // red
                ];

                const layerColor = new THREE.Color();
                const setLayerColor = (index: number, total: number) => {
                    if (total <= 1) return layerColor.copy(colorStops[0]);
                    const ratio = index / (total - 1);
                    const segment = ratio * (colorStops.length - 1);
                    const i = Math.floor(segment);
                    const f = segment - i;
                    const c1 = colorStops[Math.min(i, colorStops.length - 1)];
                    const c2 = colorStops[Math.min(i + 1, colorStops.length - 1)];
                    return layerColor.lerpColors(c1, c2, f);
                };

                // The layer colour goes in a vertex attribute, so every layer
                // shares one geometry and one material.
                const colors = new Float32Array(extrusion.length);
                let vertex = 0;
                layers.forEach((layer, idx) => {
                    const c = setLayerColor(idx, layers.length);
                    for (; vertex < layer.extrusionEnd; vertex += 1) {
                        colors[vertex * 3] = c.r;
                        colors[vertex * 3 + 1] = c.g;
                        colors[vertex * 3 + 2] = c.b;
                    }
                });

                // Center offset
                const centerX = (bounds.min[0] + bounds.max[0]) / 2;
                const centerZ = (bounds.min[2] + bounds.max[2]) / 2;

                const extrusionGeometry = new THREE.BufferGeometry();
                extrusionGeometry.setAttribute('position', new THREE.BufferAttribute(extrusion, 3));
                extrusionGeometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
                const extrusionLines = new THREE.LineSegments(
                    extrusionGeometry,
                    new THREE.LineBasicMaterial({ vertexColors: true }),
                );
                extrusionLines.position.set(-centerX, 0, -centerZ);
                scene.add(extrusionLines);

                // The second of the two move types, and drawing data for the
                // same reason as the ramp above. Dim on purpose so the extruded
                // shape stays the figure and the travel moves the ground.
                const travelGeometry = new THREE.BufferGeometry();
                travelGeometry.setAttribute('position', new THREE.BufferAttribute(travel, 3));
                const travelLines = new THREE.LineSegments(travelGeometry, new THREE.LineBasicMaterial({
                    color: 0x444466,
                    transparent: true,
                    opacity: 0.3,
                }));
                travelLines.position.set(-centerX, 0, -centerZ);
                travelLines.visible = false;
                scene.add(travelLines);

                extrusionLinesRef.current = extrusionLines;
                travelLinesRef.current = travelLines;
                layersRef.current = layers;

                // Camera position
                const sizeX = bounds.max[0] - bounds.min[0];
                const sizeY = bounds.max[1] - bounds.min[1];
                const sizeZ = bounds.max[2] - bounds.min[2];
                const maxDim = Math.max(sizeX, sizeY, sizeZ);
                const dist = maxDim * 1.2;
                camera.position.set(dist * 0.7, dist * 0.8, dist * 0.7);
                controls.target.set(0, sizeY * 0.4, 0);
                controls.update();

                setTotalLayers(layers.length);
                setVisibleLayer(layers.length - 1);
                setLoading(false);
            })
            .catch(err => {
                if (!cancelled) {
                    setError(t('preview.specialized.gcodeLoadFailed', { message: err.message }));
                    setLoading(false);
                }
            });

        // Animate
        const animate = () => {
            frameRef.current = requestAnimationFrame(animate);
            controls.update();
            renderer.render(scene, camera);
        };
        animate();

        // Resize
        const handleResize = () => {
            if (!container) return;
            const w = container.clientWidth;
            const h = container.clientHeight;
            camera.aspect = w / h;
            camera.updateProjectionMatrix();
            renderer.setSize(w, h);
        };
        const resizeObserver = new ResizeObserver(handleResize);
        resizeObserver.observe(container);

        return () => {
            cancelled = true;
            resizeObserver.disconnect();
            cancelAnimationFrame(frameRef.current);
            controls.dispose();
            renderer.dispose();
            if (container && renderer.domElement.parentNode === container) {
                container.removeChild(renderer.domElement);
            }
            for (const lines of [extrusionLinesRef.current, travelLinesRef.current]) {
                if (!lines) continue;
                lines.geometry.dispose();
                (lines.material as THREE.Material).dispose();
            }
            extrusionLinesRef.current = null;
            travelLinesRef.current = null;
            layersRef.current = [];
        };
    }, [fileUuid, filename, shareSubPath, shareToken, t]);

    // Sync showTravel ref
    useEffect(() => {
        showTravelRef.current = showTravel;
        applyVisibility(visibleLayer, showTravel);
    }, [showTravel, visibleLayer, applyVisibility]);

    const handleLayerChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const val = parseInt(e.target.value, 10);
        setVisibleLayer(val);
        // Directly update mesh visibility for instant feedback
        applyVisibility(val, showTravelRef.current);
    };

    return (
        <div className="vw-shell" style={{ minHeight: compact ? '250px' : '400px' }}>
            <div
                ref={containerRef}
                className="vw-stage vw-stage--grab"
                style={{ borderRadius: compact ? 'var(--radius-2)' : 'var(--radius-3)' }}
            />

            {/* Loading */}
            {loading && (
                <StatusPane tone="loading" overlay onMedia>{t('preview.specialized.gcodeParsing')}</StatusPane>
            )}

            {/* Error. The printer glyph stands in for StatusPane's generic
                alert because the failure is specific to the format; it now
                inherits `--danger` from `.status-pane--error` rather than
                naming a red of its own. */}
            {error && (
                <StatusPane tone="error" overlay onMedia icon={<Printer size={32} />}>{error}</StatusPane>
            )}

            {/* Controls overlay */}
            {!loading && !error && totalLayers > 0 && (
                <>
                    {/* A plate, not a panel: it floats on the rendered print,
                        so it draws from the `--on-media-*` family. The column
                        layout and the roomier padding are the only things the
                        base pill cannot give a three-row control stack. */}
                    <div
                        className="vw-plate vw-plate--top-right"
                        style={{
                            flexDirection: 'column',
                            alignItems: 'stretch',
                            padding: 'var(--space-5)',
                            whiteSpace: 'normal',
                            minWidth: compact ? '140px' : '180px',
                        }}
                    >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                            <Layers size={14} />
                            <span>{t('preview.specialized.layer')} {visibleLayer + 1} / {totalLayers}</span>
                        </div>

                        <input
                            type="range"
                            min={0}
                            max={totalLayers - 1}
                            value={visibleLayer}
                            onChange={handleLayerChange}
                            style={{
                                width: '100%',
                                accentColor: 'var(--on-media-accent)',
                                cursor: 'pointer',
                            }}
                        />

                        {/* Travel toggle */}
                        <label
                            className="vw-plate-dim"
                            style={{
                                display: 'flex', alignItems: 'center', gap: 'var(--space-3)',
                                cursor: 'pointer',
                            }}
                        >
                            <input
                                type="checkbox"
                                checked={showTravel}
                                onChange={e => setShowTravel(e.target.checked)}
                                style={{ accentColor: 'var(--on-media-accent)' }}
                            />
                            {t('preview.specialized.showTravelMoves')}
                        </label>
                    </div>

                    {/* Info badge */}
                    {!compact && (
                        <div className="vw-plate vw-plate--bottom-left vw-plate-dim">
                            <span>🖨️ {t('preview.specialized.layerCount', { count: totalLayers })}</span>
                        </div>
                    )}

                    {/* Hint */}
                    <div className="vw-plate vw-plate--bottom-right vw-hint">
                        {t('preview.specialized.dragRotateScrollZoomDot')}
                    </div>
                </>
            )}
        </div>
    );
};

export default GCodeViewer;
