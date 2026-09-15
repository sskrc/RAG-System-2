import React, { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import * as THREE from 'three';
import { Loader2, Compass } from 'lucide-react';

interface CadPreviewProps {
    value: string;
    filename: string;
}

export const CadPreview: React.FC<CadPreviewProps> = ({ value, filename }) => {
    const { t } = useTranslation();
    const containerRef = useRef<HTMLDivElement>(null);
    const [loading, setLoading] = useState(true);
    // The placeholder scene never draws `value`; it is read once, at mount, only
    // to decide whether to build the scene at all, so it must not be a dependency.
    const hasContent = useEffectEvent(() => Boolean(value));

    useEffect(() => {
        if (!containerRef.current || !hasContent()) return;

        const container = containerRef.current;
        const scene = new THREE.Scene();
        scene.background = new THREE.Color(0x1a1a1a);

        const camera = new THREE.PerspectiveCamera(45, container.clientWidth / container.clientHeight, 0.1, 1000);
        camera.position.set(5, 5, 5);
        camera.lookAt(0, 0, 0);

        const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
        renderer.setSize(container.clientWidth, container.clientHeight);
        renderer.setPixelRatio(window.devicePixelRatio);
        container.appendChild(renderer.domElement);

        const ambientLight = new THREE.AmbientLight(0xffffff, 0.5);
        scene.add(ambientLight);

        const dirLight = new THREE.DirectionalLight(0xffffff, 1);
        dirLight.position.set(2, 4, 3);
        scene.add(dirLight);

        // Helper Grid
        const grid = new THREE.GridHelper(10, 20, 0x333333, 0x222222);
        scene.add(grid);

        // CAD-style Wireframe Box for placeholder
        // In real use, we'd use a STEP loader here.
        const geo = new THREE.BoxGeometry(2, 2, 2);
        const mat = new THREE.MeshStandardMaterial({
            color: 0x4fc1ff,
            metalness: 0.8,
            roughness: 0.2,
            transparent: true,
            opacity: 0.7
        });
        const mesh = new THREE.Mesh(geo, mat);
        scene.add(mesh);

        const wire = new THREE.LineSegments(
            new THREE.EdgesGeometry(geo),
            new THREE.LineBasicMaterial({ color: 0xffffff, linewidth: 2 })
        );
        scene.add(wire);

        const animate = () => {
            requestAnimationFrame(animate);
            mesh.rotation.y += 0.005;
            wire.rotation.y += 0.005;
            renderer.render(scene, camera);
        };
        animate();

        // eslint-disable-next-line react-hooks/set-state-in-effect -- the three.js renderer canvas is appended synchronously above and needs the committed container ref, so the spinner can only be dropped here, not in a lazy useState initialiser
        setLoading(false);

        const handleResize = () => {
            camera.aspect = container.clientWidth / container.clientHeight;
            camera.updateProjectionMatrix();
            renderer.setSize(container.clientWidth, container.clientHeight);
        };
        window.addEventListener('resize', handleResize);

        return () => {
            window.removeEventListener('resize', handleResize);
            renderer.dispose();
            container.removeChild(renderer.domElement);
        };
    }, []);

    return (
        <div style={{ width: '100%', height: '100%', background: '#1a1a1a', position: 'relative' }}>
            {loading && (
                <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10, background: '#1a1a1a' }}>
                    <Loader2 className="animate-spin" size={32} />
                </div>
            )}
            <div ref={containerRef} style={{ width: '100%', height: '100%' }} />

            <div style={{ position: 'absolute', top: '16px', left: '16px', display: 'flex', gap: 'var(--space-4)', zIndex: 5 }}>
                <div style={{ background: '#252526', border: '1px solid #333', padding: 'var(--space-3) var(--space-5)', borderRadius: 'var(--radius-1)', fontSize: 'var(--text-2)', color: '#ccc', display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                    <Compass size={14} /> {t('preview.specialized.cadView')}: {filename}
                </div>
            </div>

            <div style={{ position: 'absolute', bottom: '16px', left: '16px', fontSize: 'var(--text-1)', color: '#666', maxWidth: '200px' }}>
                {t('preview.specialized.cadNote')}
            </div>
        </div>
    );
};

export default CadPreview;
