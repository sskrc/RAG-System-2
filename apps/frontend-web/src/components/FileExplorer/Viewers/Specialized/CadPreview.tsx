import React, { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import * as THREE from 'three';
import { Compass } from 'lucide-react';
import { STAGE, hexToInt } from '../Common/viewerPalette';
import { disposeThreeScene } from '../Common/disposeThreeScene';
import StatusPane from '../../../common/StatusPane';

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
        // The same ground `.vw-stage` paints on the wrapper below, so the clear
        // colour and the element's background cannot drift apart the way the two
        // hand-written #1a1a1a's could. Fixed across themes: the stage is the
        // constant a model is judged against. A THREE.Color cannot read a custom
        // property, which is what `viewerPalette` exists for.
        scene.background = new THREE.Color(hexToInt(STAGE.ground));

        const camera = new THREE.PerspectiveCamera(45, container.clientWidth / container.clientHeight, 0.1, 1000);
        camera.position.set(5, 5, 5);
        camera.lookAt(0, 0, 0);

        const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
        renderer.setSize(container.clientWidth, container.clientHeight);
        renderer.setPixelRatio(window.devicePixelRatio);
        container.appendChild(renderer.domElement);

        // Lighting, and the box's material and wireframe further down, are the
        // look of the rendered model rather than viewer chrome, so they stay
        // literals and do not follow the app's theme.
        const ambientLight = new THREE.AmbientLight(0xffffff, 0.5);
        scene.add(ambientLight);

        const dirLight = new THREE.DirectionalLight(0xffffff, 1);
        dirLight.position.set(2, 4, 3);
        scene.add(dirLight);

        // Helper Grid. Scene furniture rather than part of the model, so it takes
        // the shared pair every 3D viewer's floor now uses.
        const grid = new THREE.GridHelper(10, 20, hexToInt(STAGE.gridMajor), hexToInt(STAGE.gridMinor));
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

        // The frame id is kept so the cleanup can stop the loop: it used to
        // run on after unmount, drawing every frame with a disposed renderer
        // (PA-272).
        let frame = 0;
        const animate = () => {
            frame = requestAnimationFrame(animate);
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
            cancelAnimationFrame(frame);
            window.removeEventListener('resize', handleResize);
            // The box, its edges and the grid, and the WebGL context.
            disposeThreeScene(scene, renderer);
        };
    }, []);

    return (
        /* The viewer is one media stage - the rectangle the render occupies - so
           the ground is fixed across themes and the filename chip and the note
           below it are on-media rather than app chrome. */
        <div className="vw-stage" style={{ width: '100%', height: '100%' }}>
            {loading && <StatusPane tone="loading" overlay onMedia />}
            <div ref={containerRef} style={{ width: '100%', height: '100%' }} />

            {/* `.vw-plate` is a single-line pill, where the hand-written chip
                let a long filename wrap, so the label ellipsises and the plate
                is capped instead - the stage clips anything wider. */}
            <div className="vw-plate vw-plate--top-left" style={{ maxWidth: 'calc(100% - var(--space-8))' }}>
                <Compass size={14} style={{ flexShrink: 0 }} />
                <span className="ui-text-ellipsis" style={{ minWidth: 0 }}>
                    {t('preview.specialized.cadView')}: {filename}
                </span>
            </div>

            {/* `--block` because this one wraps inside its 200px: the base plate
                is a single-line pill, which is right for the chip above and
                wrong here. */}
            <div className="vw-plate vw-plate--block vw-plate--bottom-left vw-hint" style={{ maxWidth: '200px' }}>
                {t('preview.specialized.cadNote')}
            </div>
        </div>
    );
};

export default CadPreview;
