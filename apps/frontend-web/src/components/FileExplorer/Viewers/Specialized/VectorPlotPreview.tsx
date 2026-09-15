import React, { useMemo, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import * as THREE from 'three';
import { Activity, Info, Box } from 'lucide-react';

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

    const ext = filename.split('.').pop()?.toLowerCase();

    useEffect(() => {
        if (!canvasRef.current || vectors.length === 0) return;
        const container = canvasRef.current;
        const scene = new THREE.Scene();
        scene.background = new THREE.Color(0x0a0a0a);

        const camera = new THREE.PerspectiveCamera(45, container.clientWidth / container.clientHeight, 0.1, 1000);
        camera.position.set(2, 2, 2);

        const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
        renderer.setSize(container.clientWidth, container.clientHeight);
        renderer.setPixelRatio(window.devicePixelRatio);
        container.appendChild(renderer.domElement);

        // Import OrbitControls dynamically
        let controls: any;
        import('three/examples/jsm/controls/OrbitControls.js').then(({ OrbitControls }) => {
            controls = new OrbitControls(camera, renderer.domElement);
            controls.enableDamping = true;
            controls.dampingFactor = 0.05;
        });

        // Origin axes
        scene.add(new THREE.AxesHelper(1));

        // Sphere grid
        const sphereGeo = new THREE.SphereGeometry(1, 32, 16);
        const sphereMat = new THREE.MeshBasicMaterial({ color: 0x333333, wireframe: true, transparent: true, opacity: 0.1 });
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
            window.removeEventListener('resize', handleResize);
            cancelAnimationFrame(frameId);
            renderer.dispose();
            if (container.contains(renderer.domElement)) container.removeChild(renderer.domElement);
        };
    }, [vectors]);

    return (
        <div style={{ width: '100%', height: '100%', background: '#1a1a1a', color: '#ccc', display: 'flex', flexDirection: 'column' }}>
            <div style={{ padding: 'var(--space-6)', borderBottom: '1px solid #333', display: 'flex', gap: 'var(--space-4)', alignItems: 'center', fontSize: 'var(--text-3)', color: '#888' }}>
                <Activity size={16} /> {t('preview.vector.title', { ext: ext?.toUpperCase() })}
            </div>
            <div style={{ flex: 1, padding: 'var(--space-8)', overflow: 'hidden', display: 'flex', gap: 'var(--space-8)' }}>
                {/* Data Stats */}
                <div style={{ width: '280px', display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}>
                    <div style={{ background: '#252526', borderRadius: 'var(--radius-2)', border: '1px solid #333', padding: 'var(--space-6)' }}>
                        <div style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-5)', opacity: 0.7 }}>{t('preview.vector.statistics')}</div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 'var(--text-2)' }}>
                                <span>{t('preview.vector.entries')}:</span>
                                <span style={{ color: '#fff' }}>{vectors.length > 0 ? vectors.length : magnitudes.length}</span>
                            </div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 'var(--text-2)' }}>
                                <span>{t('preview.vector.minMag')}:</span>
                                <span style={{ color: '#fff' }}>{magnitudes.length ? Math.min(...magnitudes).toFixed(3) : '-'}</span>
                            </div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 'var(--text-2)' }}>
                                <span>{t('preview.vector.maxMag')}:</span>
                                <span style={{ color: '#fff' }}>{magnitudes.length ? Math.max(...magnitudes).toFixed(3) : '-'}</span>
                            </div>
                        </div>
                    </div>

                    {vectors.length > 0 && (
                        <div style={{ background: '#252526', borderRadius: 'var(--radius-2)', border: '1px solid #333', padding: 'var(--space-6)' }}>
                            <div style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-5)', opacity: 0.7, display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}><Box size={14} /> {t('preview.vector.spatialView')}</div>
                            <div style={{ fontSize: 'var(--text-2)', opacity: 0.5, lineHeight: 'var(--leading-normal)' }}>
                                {t('preview.vector.colorsHint')}
                                <div style={{ color: '#ff4444', marginTop: 'var(--space-2)' }}>• {t('preview.vector.redDirection')}</div>
                                <div style={{ color: '#44ff44' }}>• {t('preview.vector.greenDirection')}</div>
                                <div style={{ color: '#4444ff' }}>• {t('preview.vector.blueDirection')}</div>
                            </div>
                        </div>
                    )}

                    <div style={{ marginTop: 'auto', fontSize: 'var(--text-2)', opacity: 0.5, lineHeight: 'var(--leading-normal)', display: 'flex', gap: 'var(--space-3)' }}>
                        <Info size={12} />
                        {t('preview.vector.description')}
                    </div>
                </div>

                {/* Main Content Area */}
                <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 'var(--space-8)', overflowY: 'auto' }}>
                    {/* 3D Visualization */}
                    {vectors.length > 0 && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                            <div style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', opacity: 0.7 }}>{t('preview.vector.gradientSphere')}</div>
                            <div ref={canvasRef} style={{ width: '100%', height: '450px', background: '#000', borderRadius: 'var(--radius-3)', border: '1px solid #333', position: 'relative', overflow: 'hidden' }}>
                                <div style={{ position: 'absolute', top: '12px', left: '12px', fontSize: 'var(--text-1)', color: '#666', zIndex: 10 }}>{t('preview.vector.dragHint')}</div>
                            </div>
                        </div>
                    )}

                    {/* 2D Magnitudes Plot */}
                    <div style={{ background: '#111', borderRadius: 'var(--radius-3)', border: '1px solid #333', padding: 'var(--space-7)' }}>
                        <div style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-6)', opacity: 0.7 }}>{t('preview.vector.magnitudes')}</div>
                        <div style={{ width: '100%', height: '120px', display: 'flex', alignItems: 'flex-end', gap: 'var(--space-1)' }}>
                            {magnitudes.slice(0, 500).map((v, i) => {
                                const max = Math.max(...magnitudes) || 1;
                                const h = (v / max) * 100;
                                return (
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
                    <div style={{ background: '#111', borderRadius: 'var(--radius-3)', border: '1px solid #333', padding: 'var(--space-7)' }}>
                        <div style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-5)', opacity: 0.7 }}>{t('preview.vector.samplesFirst')}</div>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(80px, 1fr))', gap: 'var(--space-2)', fontSize: 'var(--text-2)' }}>
                            {magnitudes.slice(0, 100).map((v, i) => (
                                <div key={i} style={{ padding: 'var(--space-3)', background: '#252526', borderRadius: 'var(--radius-1)', textAlign: 'center' }}>{v.toFixed(4)}</div>
                            ))}
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
};

export default VectorPlotPreview;
