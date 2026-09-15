import React, { useEffect, useRef, useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Loader2, Layers, Printer } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';
import { apiFetch } from '../../../../lib/api';

interface GCodeViewerProps {
    fileUuid: string;
    filename: string;
    compact?: boolean;
    shareToken?: string;
    shareSubPath?: string;
}

interface GCodeLayer {
    z: number;
    extrusion: THREE.Vector3[]; // pairs of points for extrusion lines
    travel: THREE.Vector3[];    // pairs of points for travel lines
}

function parseGCode(text: string): { layers: GCodeLayer[]; bounds: { min: THREE.Vector3; max: THREE.Vector3 } } {
    const lines = text.split('\n');
    const layers: GCodeLayer[] = [];
    let currentLayer: GCodeLayer | null = null;

    let x = 0, y = 0, z = 0, e = 0;
    let prevX = 0, prevY = 0, prevZ = 0, prevE = 0;
    let absoluteExtrusion = true;
    let lastZ = -999;

    const bounds = {
        min: new THREE.Vector3(Infinity, Infinity, Infinity),
        max: new THREE.Vector3(-Infinity, -Infinity, -Infinity),
    };

    for (const rawLine of lines) {
        const line = rawLine.split(';')[0].trim();
        if (!line) continue;

        // Check for relative/absolute extrusion
        if (line === 'M82') { absoluteExtrusion = true; continue; }
        if (line === 'M83') { absoluteExtrusion = false; continue; }
        // Reset E
        if (line.startsWith('G92')) {
            const eMatch = line.match(/E([-\d.]+)/i);
            if (eMatch) e = parseFloat(eMatch[1]);
            continue;
        }

        if (!line.startsWith('G0') && !line.startsWith('G1')) continue;

        // Parse parameters
        const xMatch = line.match(/X([-\d.]+)/i);
        const yMatch = line.match(/Y([-\d.]+)/i);
        const zMatch = line.match(/Z([-\d.]+)/i);
        const eMatch = line.match(/E([-\d.]+)/i);

        prevX = x; prevY = y; prevZ = z; prevE = e;

        if (xMatch) x = parseFloat(xMatch[1]);
        if (yMatch) y = parseFloat(yMatch[1]);
        if (zMatch) z = parseFloat(zMatch[1]);
        if (eMatch) {
            if (absoluteExtrusion) {
                e = parseFloat(eMatch[1]);
            } else {
                e = prevE + parseFloat(eMatch[1]);
            }
        }

        // New layer detection on Z change
        if (z !== lastZ) {
            currentLayer = { z, extrusion: [], travel: [] };
            layers.push(currentLayer);
            lastZ = z;
        }

        if (!currentLayer) continue;

        // Only track XY moves (skip pure Z moves)
        if (!xMatch && !yMatch) continue;

        const isExtruding = eMatch ? (e > prevE + 0.0001) : false;

        if (isExtruding) {
            currentLayer.extrusion.push(
                new THREE.Vector3(prevX, prevZ, prevY),
                new THREE.Vector3(x, z, y)
            );
        } else {
            currentLayer.travel.push(
                new THREE.Vector3(prevX, prevZ, prevY),
                new THREE.Vector3(x, z, y)
            );
        }

        // Update bounds
        bounds.min.x = Math.min(bounds.min.x, x);
        bounds.min.y = Math.min(bounds.min.y, z);
        bounds.min.z = Math.min(bounds.min.z, y);
        bounds.max.x = Math.max(bounds.max.x, x);
        bounds.max.y = Math.max(bounds.max.y, z);
        bounds.max.z = Math.max(bounds.max.z, y);
    }

    return { layers, bounds };
}

const GCodeViewer: React.FC<GCodeViewerProps> = ({ fileUuid, filename, compact = false, shareToken, shareSubPath }) => {
    const { t } = useTranslation();
    const containerRef = useRef<HTMLDivElement>(null);
    const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
    const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
    const controlsRef = useRef<OrbitControls | null>(null);
    const sceneRef = useRef<THREE.Scene | null>(null);
    const frameRef = useRef<number>(0);
    const layerMeshesRef = useRef<THREE.LineSegments[]>([]);
    const travelMeshesRef = useRef<THREE.LineSegments[]>([]);
    const showTravelRef = useRef(false);

    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [totalLayers, setTotalLayers] = useState(0);
    const [visibleLayer, setVisibleLayer] = useState(0);
    const [showTravel, setShowTravel] = useState(false);

    const applyVisibility = useCallback((maxLayer: number, travel: boolean) => {
        layerMeshesRef.current.forEach((mesh, i) => {
            mesh.visible = i <= maxLayer;
        });
        travelMeshesRef.current.forEach((mesh, i) => {
            mesh.visible = travel && i <= maxLayer;
        });
    }, []);

    useEffect(() => {
        const container = containerRef.current;
        if (!container) return;
        let cancelled = false;

        // Reset refs for clean state (handles React Strict Mode double-mount)
        layerMeshesRef.current = [];
        travelMeshesRef.current = [];

        const scene = new THREE.Scene();
        scene.background = new THREE.Color(0x1a1a2e);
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

        // Grid - build plate grid
        const gridHelper = new THREE.GridHelper(250, 25, 0x333355, 0x222244);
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

                const { layers, bounds } = parseGCode(text);
                if (layers.length === 0) {
                    setError(t('preview.specialized.gcodeNoLayers'));
                    setLoading(false);
                    return;
                }

                // Color gradient for layers (blue -> cyan -> green -> yellow -> red)
                const colorStops = [
                    new THREE.Color(0x3b82f6), // blue
                    new THREE.Color(0x06b6d4), // cyan
                    new THREE.Color(0x22c55e), // green
                    new THREE.Color(0xeab308), // yellow
                    new THREE.Color(0xef4444), // red
                ];

                const getLayerColor = (index: number, total: number): THREE.Color => {
                    if (total <= 1) return colorStops[0];
                    const ratio = index / (total - 1);
                    const segment = ratio * (colorStops.length - 1);
                    const i = Math.floor(segment);
                    const f = segment - i;
                    const c1 = colorStops[Math.min(i, colorStops.length - 1)];
                    const c2 = colorStops[Math.min(i + 1, colorStops.length - 1)];
                    return new THREE.Color().lerpColors(c1, c2, f);
                };

                const travelMaterial = new THREE.LineBasicMaterial({
                    color: 0x444466,
                    transparent: true,
                    opacity: 0.3,
                });

                // Center offset
                const centerX = (bounds.min.x + bounds.max.x) / 2;
                const centerZ = (bounds.min.z + bounds.max.z) / 2;

                const newLayerMeshes: THREE.LineSegments[] = [];
                const newTravelMeshes: THREE.LineSegments[] = [];

                layers.forEach((layer, idx) => {
                    // Extrusion lines
                    if (layer.extrusion.length > 0) {
                        const geometry = new THREE.BufferGeometry();
                        const points = layer.extrusion.map(p =>
                            new THREE.Vector3(p.x - centerX, p.y, p.z - centerZ)
                        );
                        geometry.setFromPoints(points);
                        const material = new THREE.LineBasicMaterial({
                            color: getLayerColor(idx, layers.length),
                            linewidth: 1,
                        });
                        const lineSegments = new THREE.LineSegments(geometry, material);
                        scene.add(lineSegments);
                        newLayerMeshes.push(lineSegments);
                    } else {
                        // Empty placeholder to keep index alignment
                        const empty = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial());
                        empty.visible = false;
                        scene.add(empty);
                        newLayerMeshes.push(empty);
                    }

                    // Travel lines
                    if (layer.travel.length > 0) {
                        const geometry = new THREE.BufferGeometry();
                        const points = layer.travel.map(p =>
                            new THREE.Vector3(p.x - centerX, p.y, p.z - centerZ)
                        );
                        geometry.setFromPoints(points);
                        const lineSegments = new THREE.LineSegments(geometry, travelMaterial);
                        lineSegments.visible = false;
                        scene.add(lineSegments);
                        newTravelMeshes.push(lineSegments);
                    } else {
                        const empty = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial());
                        empty.visible = false;
                        scene.add(empty);
                        newTravelMeshes.push(empty);
                    }
                });

                // Assign refs atomically
                layerMeshesRef.current = newLayerMeshes;
                travelMeshesRef.current = newTravelMeshes;

                // Camera position
                const sizeX = bounds.max.x - bounds.min.x;
                const sizeY = bounds.max.y - bounds.min.y;
                const sizeZ = bounds.max.z - bounds.min.z;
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
            layerMeshesRef.current.forEach(m => { m.geometry.dispose(); (m.material as THREE.Material).dispose(); });
            travelMeshesRef.current.forEach(m => { m.geometry.dispose(); (m.material as THREE.Material).dispose(); });
            layerMeshesRef.current = [];
            travelMeshesRef.current = [];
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
        <div style={{ width: '100%', height: '100%', position: 'relative', minHeight: compact ? '250px' : '400px' }}>
            <div
                ref={containerRef}
                style={{
                    width: '100%',
                    height: '100%',
                    borderRadius: compact ? 'var(--radius-2)' : 'var(--radius-3)',
                    overflow: 'hidden',
                    cursor: 'grab',
                }}
            />

            {/* Loading */}
            {loading && (
                <div style={{
                    position: 'absolute', inset: 0,
                    display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
                    background: 'rgba(26, 26, 46, 0.9)', backdropFilter: 'blur(8px)',
                    borderRadius: compact ? 'var(--radius-2)' : 'var(--radius-3)', gap: 'var(--space-5)',
                }}>
                    <Loader2 size={32} color="#06b6d4" style={{ animation: 'spin 1s linear infinite' }} />
                    <span style={{ color: 'rgba(255,255,255,0.6)', fontSize: 'var(--text-3)' }}>{t('preview.specialized.gcodeParsing')}</span>
                </div>
            )}

            {/* Error */}
            {error && (
                <div style={{
                    position: 'absolute', inset: 0,
                    display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
                    background: 'rgba(26, 26, 46, 0.95)', borderRadius: compact ? 'var(--radius-2)' : 'var(--radius-3)', gap: 'var(--space-4)',
                }}>
                    <Printer size={32} color="#ef4444" />
                    <span style={{ color: '#fca5a5', fontSize: 'var(--text-3)', textAlign: 'center', padding: '0 var(--space-6)' }}>{error}</span>
                </div>
            )}

            {/* Controls overlay */}
            {!loading && !error && totalLayers > 0 && (
                <>
                    <div style={{
                        position: 'absolute',
                        top: '12px',
                        right: '12px',
                        background: 'rgba(0,0,0,0.6)',
                        backdropFilter: 'blur(8px)',
                        border: '1px solid rgba(255,255,255,0.1)',
                        borderRadius: 'var(--radius-2)',
                        padding: 'var(--space-5)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 'var(--space-4)',
                        minWidth: compact ? '140px' : '180px',
                    }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', fontSize: 'var(--text-2)', color: 'rgba(255,255,255,0.7)' }}>
                            <Layers size={14} color="#06b6d4" />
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
                                accentColor: '#06b6d4',
                                cursor: 'pointer',
                            }}
                        />

                        {/* Travel toggle */}
                        <label style={{
                            display: 'flex', alignItems: 'center', gap: 'var(--space-3)',
                            fontSize: 'var(--text-2)', color: 'rgba(255,255,255,0.5)', cursor: 'pointer',
                        }}>
                            <input
                                type="checkbox"
                                checked={showTravel}
                                onChange={e => setShowTravel(e.target.checked)}
                                style={{ accentColor: '#06b6d4' }}
                            />
                            {t('preview.specialized.showTravelMoves')}
                        </label>
                    </div>

                    {/* Info badge */}
                    {!compact && (
                        <div style={{
                            position: 'absolute', bottom: '12px', left: '12px',
                            background: 'rgba(0,0,0,0.5)', backdropFilter: 'blur(8px)',
                            border: '1px solid rgba(255,255,255,0.08)', borderRadius: 'var(--radius-2)',
                            padding: 'var(--space-3) var(--space-5)', fontSize: 'var(--text-2)', color: 'rgba(255,255,255,0.5)',
                            display: 'flex', gap: 'var(--space-6)',
                        }}>
                            <span>🖨️ {t('preview.specialized.layerCount', { count: totalLayers })}</span>
                        </div>
                    )}

                    {/* Hint */}
                    <div style={{
                        position: 'absolute', bottom: '12px', right: '12px',
                        background: 'rgba(0,0,0,0.4)', borderRadius: 'var(--radius-1)',
                        padding: 'var(--space-2) var(--space-4)', fontSize: 'var(--text-1)', color: 'rgba(255,255,255,0.3)',
                    }}>
                        {t('preview.specialized.dragRotateScrollZoomDot')}
                    </div>
                </>
            )}

            <style>{`
                @keyframes spin {
                    from { transform: rotate(0deg); }
                    to { transform: rotate(360deg); }
                }
            `}</style>
        </div>
    );
};

export default GCodeViewer;
