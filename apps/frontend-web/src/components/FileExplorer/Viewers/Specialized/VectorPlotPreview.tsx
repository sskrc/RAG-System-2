import React, { useMemo, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import * as THREE from 'three';
import { Activity, Info, Box } from 'lucide-react';
import { STAGE, hexToInt } from '../Common/viewerPalette';
import { disposeThreeScene } from '../Common/disposeThreeScene';
import { arrayMax, arrayMin } from '../../../../utils/arrayExtent';

interface VectorPlotPreviewProps {
    value: string;
    filename: string;
}

export const VectorPlotPreview: React.FC<VectorPlotPreviewProps> = ({ value, filename }) => {
    const { t } = useTranslation();
    const canvasRef = useRef<HTMLDivElement>(null);

    // Improved parsing for bval/bvec
    const vectors = useMemo(() => {
        const rawLines = value.trim().split('\n').filter(l => l.trim() !== '');
        const lines = rawLines.map(l => l.trim().split(/\s+/).map(Number));

        if (lines.length === 3 && lines[0].length > 1) {
            // Layout: X row, Y row, Z row (standard FSL/MRTrix bvec format)
            const [xs, ys, zs] = lines;
            const len = Math.min(xs.length, ys.length, zs.length);
            return Array.from({ length: len }, (_, i) => [xs[i] || 0, ys[i] || 0, zs[i] || 0]);
        }

        // Layout: N rows of triplets (standard bvec format or bval/bvec combined)
        const flattened = lines.flat();
        const triplets: number[][] = [];
        for (let i = 0; i < flattened.length - 2; i += 3) {
            const x = flattened[i];
            const y = flattened[i + 1];
            const z = flattened[i + 2];
            if (x !== undefined && y !== undefined && z !== undefined && !isNaN(x) && !isNaN(y) && !isNaN(z)) {
                triplets.push([x, y, z]);
            }
        }
        return triplets;
    }, [value]);

    const magnitudes = useMemo(() => {
        if (vectors.length > 0) {
            return vectors.map(([x, y, z]) => Math.sqrt(x * x + y * y + z * z));
        }
        return value.trim().split(/\s+/).map(Number).filter(n => !isNaN(n));
    }, [value, vectors]);
    // Not spread into Math.min / Math.max: a long bval file has more values
    // than fit as arguments (PA-210). Computed once, not once per bar.
    const magMin = useMemo(() => arrayMin(magnitudes), [magnitudes]);
    const magMax = useMemo(() => arrayMax(magnitudes), [magnitudes]);

    const ext = filename.split('.').pop()?.toLowerCase();

    useEffect(() => {
        if (!canvasRef.current || vectors.length === 0) return;
        const container = canvasRef.current;
        const scene = new THREE.Scene();
        // The same ground `.vw-stage` paints on the wrapper below, so the clear
        // colour and the element's background cannot drift apart the way a
        // hand-picked 0x0a0a0a next to a CSS `#000` did. Fixed across themes:
        // the stage is the constant the gradient directions are judged against,
        // and a THREE.Color cannot read a custom property anyway, which is what
        // `viewerPalette` exists for.
        scene.background = new THREE.Color(hexToInt(STAGE.ground));

        const camera = new THREE.PerspectiveCamera(45, container.clientWidth / container.clientHeight, 0.1, 1000);
        camera.position.set(2, 2, 2);

        const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
        renderer.setSize(container.clientWidth, container.clientHeight);
        renderer.setPixelRatio(window.devicePixelRatio);
        container.appendChild(renderer.domElement);

        // Import OrbitControls dynamically
        let disposed = false;
        let controls: { update(): void; dispose(): void } | null = null;
        import('three/examples/jsm/controls/OrbitControls.js').then(({ OrbitControls }) => {
            // Unmounted while the module loaded: binding now would leave
            // listeners on a canvas nobody frees.
            if (disposed) return;
            const orbit = new OrbitControls(camera, renderer.domElement);
            orbit.enableDamping = true;
            orbit.dampingFactor = 0.05;
            controls = orbit;
        });

        // Origin axes. The three.js default R/G/B axis colours are left alone on
        // purpose: they are the same X/Y/Z key the vectors themselves are drawn
        // in, and the legend in the panel names.
        scene.add(new THREE.AxesHelper(1));

        // Sphere grid. The unit sphere is this viewer's gridline - scene
        // furniture rather than part of the data - so it takes the shared pair
        // every 3D viewer's grid now uses instead of a sixth hand-picked grey.
        // It cannot be a token: CSS does not reach inside the scene.
        const sphereGeo = new THREE.SphereGeometry(1, 32, 16);
        const sphereMat = new THREE.MeshBasicMaterial({ color: hexToInt(STAGE.gridMajor), wireframe: true, transparent: true, opacity: 0.1 });
        scene.add(new THREE.Mesh(sphereGeo, sphereMat));

        // Group for vectors
        const vectorGroup = new THREE.Group();

        vectors.forEach(([x, y, z]) => {
            const mag = Math.sqrt(x * x + y * y + z * z) || 1;
            const nx = x / mag;
            const ny = y / mag;
            const nz = z / mag;

            // Vector Line
            const lineGeo = new THREE.BufferGeometry().setFromPoints([
                new THREE.Vector3(0, 0, 0),
                new THREE.Vector3(nx, ny, nz)
            ]);

            // The vector's own colour IS the datum: rgb(|x|, |y|, |z|), so a
            // gradient pointing along X comes out red and one along Z blue.
            // Drawing data, never a token - the panel's legend explains it.
            const color = new THREE.Color(Math.abs(nx), Math.abs(ny), Math.abs(nz));
            const lineMat = new THREE.LineBasicMaterial({
                color: color,
                transparent: true,
                opacity: 0.4
            });
            vectorGroup.add(new THREE.Line(lineGeo, lineMat));

            // Point at end
            const dotGeo = new THREE.SphereGeometry(0.015, 8, 8);
            const dotMat = new THREE.MeshBasicMaterial({ color: color });
            const dot = new THREE.Mesh(dotGeo, dotMat);
            dot.position.set(nx, ny, nz);
            vectorGroup.add(dot);
        });

        scene.add(vectorGroup);

        let frameId: number;
        const animate = () => {
            frameId = requestAnimationFrame(animate);
            if (controls) controls.update();
            renderer.render(scene, camera);
        };
        animate();

        const handleResize = () => {
            camera.aspect = container.clientWidth / container.clientHeight;
            camera.updateProjectionMatrix();
            renderer.setSize(container.clientWidth, container.clientHeight);
        };
        window.addEventListener('resize', handleResize);

        return () => {
            disposed = true;
            window.removeEventListener('resize', handleResize);
            cancelAnimationFrame(frameId);
            // Every vector has its own line and dot geometry and material,
            // and the controls hold listeners on the canvas: all of it, and
            // the WebGL context, used to wait for GC.
            disposeThreeScene(scene, renderer, controls);
        };
    }, [vectors]);

    return (
        <div className="vw-shell">
            <div className="vw-bar">
                <Activity size={16} /> {t('preview.vector.title', { ext: ext?.toUpperCase() })}
            </div>
            <div style={{ flex: 1, padding: 'var(--space-8)', overflow: 'hidden', display: 'flex', gap: 'var(--space-8)' }}>
                {/* Data Stats. Left as a bare column of cards on the viewer ground
                    rather than `.vw-panel`: that class is a sunken well beside the
                    content, and here the cards are lifted OFF the ground, which is
                    the relationship the plot wells further right depend on. */}
                <div style={{ width: '280px', display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}>
                    <div className="vw-card">
                        <div className="vw-card-label">{t('preview.vector.statistics')}</div>
                        <div className="vw-kv">
                            <span className="vw-kv-key">{t('preview.vector.entries')}:</span>
                            <span className="vw-kv-value">{vectors.length > 0 ? vectors.length : magnitudes.length}</span>
                            <span className="vw-kv-key">{t('preview.vector.minMag')}:</span>
                            <span className="vw-kv-value">{magnitudes.length ? magMin.toFixed(3) : '-'}</span>
                            <span className="vw-kv-key">{t('preview.vector.maxMag')}:</span>
                            <span className="vw-kv-value">{magnitudes.length ? magMax.toFixed(3) : '-'}</span>
                        </div>
                    </div>

                    {vectors.length > 0 && (
                        <div className="vw-card">
                            <div className="vw-card-label" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}><Box size={14} /> {t('preview.vector.spatialView')}</div>
                            <div style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', lineHeight: 'var(--leading-normal)' }}>
                                {t('preview.vector.colorsHint')}
                                {/* Legend swatches, not chrome: the three bullets are the
                                    rgb(|x|, |y|, |z|) colouring the scene above paints each
                                    vector in, so pure red / green / blue name the X / Y / Z
                                    axes and stay literals. The label around them follows
                                    the theme; the key to the drawing cannot. */}
                                <div style={{ color: '#ff4444', marginTop: 'var(--space-2)' }}>• {t('preview.vector.redDirection')}</div>
                                <div style={{ color: '#44ff44' }}>• {t('preview.vector.greenDirection')}</div>
                                <div style={{ color: '#4444ff' }}>• {t('preview.vector.blueDirection')}</div>
                            </div>
                        </div>
                    )}

                    <div style={{ marginTop: 'auto', fontSize: 'var(--text-2)', color: 'var(--text-muted)', lineHeight: 'var(--leading-normal)', display: 'flex', gap: 'var(--space-3)' }}>
                        <Info size={12} />
                        {t('preview.vector.description')}
                    </div>
                </div>

                {/* Main Content Area */}
                <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 'var(--space-8)', overflowY: 'auto' }}>
                    {/* 3D Visualization */}
                    {vectors.length > 0 && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                            <div className="vw-section">{t('preview.vector.gradientSphere')}</div>
                            {/* The render is a media stage, so its ground is the fixed
                                `--media-ground` that `STAGE.ground` mirrors in the scene
                                above, and the hint floating on it draws from the
                                `--on-media-*` family rather than `--text-muted`, which
                                would invert to near-black over the render. `flex: none`
                                because `.vw-stage` normally fills its slot and this one is
                                a fixed-height figure inside a scrolling column. The frame
                                and the corner radius around it are chrome and stay. */}
                            <div ref={canvasRef} className="vw-stage" style={{ flex: 'none', width: '100%', height: '450px', borderRadius: 'var(--radius-3)', border: '1px solid var(--border-color)' }}>
                                {/* zIndex stays: three.js appends its canvas after this
                                    element, so without it the render paints over the hint. */}
                                <div className="vw-plate vw-plate--top-left vw-hint" style={{ zIndex: 10 }}>{t('preview.vector.dragHint')}</div>
                            </div>
                        </div>
                    )}

                    {/* 2D Magnitudes Plot.

                        Both wells below were drawn DARKER than the panel cards on the
                        left, and that is deliberate: a chart ground is a well the bars
                        stand in, not a surface lifted off the page. `.vw-card` fills
                        with the raised `--surface-color`, which would flip that around,
                        so they take the class's frame and `--bar-sunken` for the fill. */}
                    <div className="vw-card" style={{ background: 'var(--bar-sunken)' }}>
                        <div className="vw-card-label">{t('preview.vector.magnitudes')}</div>
                        <div style={{ width: '100%', height: '120px', display: 'flex', alignItems: 'flex-end', gap: 'var(--space-1)' }}>
                            {magnitudes.slice(0, 500).map((v, i) => {
                                const max = magMax || 1;
                                const h = (v / max) * 100;
                                return (
                                    // The bar's hue is the magnitude itself, a 200-260deg
                                    // ramp over the range, so the fill is drawing data and
                                    // does not move with the theme.
                                    <div key={i} title={t('preview.vector.indexValue', { index: i, value: v })} style={{
                                        flex: 1,
                                        height: `${Math.max(2, h)}%`,
                                        background: `hsl(${200 + (v / max) * 60}, 70%, 50%)`,
                                        minWidth: '2px',
                                        borderRadius: 'var(--radius-1) var(--radius-1) 0 0',
                                        opacity: 0.8
                                    }} />
                                );
                            })}
                        </div>
                    </div>

                    {/* Matrix View */}
                    <div className="vw-card" style={{ background: 'var(--bar-sunken)' }}>
                        <div className="vw-card-label">{t('preview.vector.samplesFirst')}</div>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(80px, 1fr))', gap: 'var(--space-2)', fontSize: 'var(--text-2)' }}>
                            {magnitudes.slice(0, 100).map((v, i) => (
                                <div key={i} style={{ padding: 'var(--space-3)', background: 'var(--surface-color)', borderRadius: 'var(--radius-1)', textAlign: 'center' }}>{v.toFixed(4)}</div>
                            ))}
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
};

export default VectorPlotPreview;
