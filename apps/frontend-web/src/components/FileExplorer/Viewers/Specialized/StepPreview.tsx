import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import * as THREE from 'three';
import { Box, Loader2, RotateCcw } from 'lucide-react';
import occtImportJs, { type OcctImportInstance, type OcctMesh } from 'occt-import-js';
import occtWasmUrl from 'occt-import-js/dist/occt-import-js.wasm?url';
import { buildContentUrl } from '../Common/fileUrls';
import { apiFetch } from '../../../../lib/api';

interface StepPreviewProps {
    fileUuid: string;
    filename: string;
    compact?: boolean;
    shareToken?: string;
    shareSubPath?: string;
}

interface MeshStats {
    vertices: number;
    faces: number;
    meshes: number;
    edgesShown: boolean;
}

let occtPromise: Promise<OcctImportInstance> | null = null;

const loadOcct = () => {
    if (!occtPromise) {
        occtPromise = occtImportJs({
            locateFile: (path) => path.endsWith('.wasm') ? occtWasmUrl : path,
        });
    }
    return occtPromise;
};

const buildMeshObject = (meshData: OcctMesh, showEdges: boolean) => {
    const geometry = new THREE.BufferGeometry();
    const positionArray = Float32Array.from(meshData.attributes.position.array);
    geometry.setAttribute('position', new THREE.BufferAttribute(positionArray, 3));

    const indexArray = Uint32Array.from(meshData.index.array);
    geometry.setIndex(new THREE.BufferAttribute(indexArray, 1));

    if (meshData.attributes.normal) {
        geometry.setAttribute(
            'normal',
            new THREE.BufferAttribute(Float32Array.from(meshData.attributes.normal.array), 3)
        );
    } else {
        geometry.computeVertexNormals();
    }

    const defaultColor = meshData.color
        ? new THREE.Color(meshData.color[0], meshData.color[1], meshData.color[2])
        : new THREE.Color(0xb8c4d8);

    const materials: THREE.MeshStandardMaterial[] = [
        new THREE.MeshStandardMaterial({
            color: defaultColor,
            metalness: 0.12,
            roughness: 0.48,
            side: THREE.DoubleSide,
        }),
    ];

    const faceColors = meshData.brep_faces || [];
    if (faceColors.length > 0) {
        for (const faceColor of faceColors) {
            const color = faceColor.color
                ? new THREE.Color(faceColor.color[0], faceColor.color[1], faceColor.color[2])
                : defaultColor;
            materials.push(new THREE.MeshStandardMaterial({
                color,
                metalness: 0.12,
                roughness: 0.48,
                side: THREE.DoubleSide,
            }));
        }

        const triangleCount = indexArray.length / 3;
        let triangleIndex = 0;
        let faceColorIndex = 0;
        while (triangleIndex < triangleCount) {
            let lastIndex: number;
            let materialIndex: number;

            if (faceColorIndex >= faceColors.length) {
                lastIndex = triangleCount;
                materialIndex = 0;
            } else if (triangleIndex < faceColors[faceColorIndex].first) {
                lastIndex = faceColors[faceColorIndex].first;
                materialIndex = 0;
            } else {
                lastIndex = faceColors[faceColorIndex].last + 1;
                materialIndex = faceColorIndex + 1;
                faceColorIndex += 1;
            }

            geometry.addGroup(triangleIndex * 3, (lastIndex - triangleIndex) * 3, materialIndex);
            triangleIndex = lastIndex;
        }
    }

    const mesh = new THREE.Mesh(geometry, materials.length > 1 ? materials : materials[0]);
    mesh.name = meshData.name || 'STEP mesh';

    const group = new THREE.Group();
    group.add(mesh);

    if (showEdges) {
        const edges = new THREE.LineSegments(
            new THREE.EdgesGeometry(geometry, 35),
            new THREE.LineBasicMaterial({
                color: 0x1f2937,
                transparent: true,
                opacity: 0.42,
            })
        );
        edges.name = `${mesh.name} edges`;
        group.add(edges);
    }

    return group;
};

const disposeObject = (object: THREE.Object3D) => {
    object.traverse((child) => {
        const maybeRenderable = child as THREE.Mesh | THREE.LineSegments;
        const geometry = maybeRenderable.geometry;
        const material = maybeRenderable.material;

        geometry?.dispose();
        if (Array.isArray(material)) {
            material.forEach((m) => m.dispose());
        } else {
            material?.dispose();
        }
    });
};

const StepPreview: React.FC<StepPreviewProps> = ({ fileUuid, filename, compact = false, shareToken, shareSubPath }) => {
    const { t } = useTranslation();
    const containerRef = useRef<HTMLDivElement>(null);
    const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
    const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
    const controlsRef = useRef<any>(null);
    const modelRef = useRef<THREE.Object3D | null>(null);
    const frameRef = useRef<number>(0);
    const [loading, setLoading] = useState(true);
    const [status, setStatus] = useState('Initializing CAD kernel...');
    const [error, setError] = useState<string | null>(null);
    const [stats, setStats] = useState<MeshStats | null>(null);

    const resolveUrl = useCallback(() => buildContentUrl(fileUuid, shareToken), [fileUuid, shareToken]);

    const fitCameraToObject = (object: THREE.Object3D) => {
        const camera = cameraRef.current;
        const controls = controlsRef.current;
        if (!camera) return;

        const box = new THREE.Box3().setFromObject(object);
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());
        const maxDim = Math.max(size.x, size.y, size.z);
        const fitDim = maxDim > 0 ? maxDim : 1;
        const distance = (fitDim / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2))) * 1.65;

        camera.near = Math.max(fitDim / 10000, 0.001);
        camera.far = Math.max(fitDim * 10000, distance * 8);
        camera.position.set(center.x + distance, center.y - distance * 1.15, center.z + distance * 0.75);
        camera.lookAt(center);
        camera.updateProjectionMatrix();

        if (controls) {
            controls.target.copy(center);
            controls.update();
        }
    };

    useEffect(() => {
        const container = containerRef.current;
        if (!container) return;

        let disposed = false;
        const abortController = new AbortController();

        const scene = new THREE.Scene();
        scene.background = new THREE.Color(0x0b1020);

        const camera = new THREE.PerspectiveCamera(
            45,
            Math.max(container.clientWidth, 1) / Math.max(container.clientHeight, 1),
            0.1,
            100000
        );
        camera.up.set(0, 0, 1);
        camera.position.set(120, -160, 100);
        cameraRef.current = camera;

        const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
        renderer.setSize(container.clientWidth, container.clientHeight);
        renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = 1.08;
        container.appendChild(renderer.domElement);
        rendererRef.current = renderer;

        const grid = new THREE.GridHelper(200, 20, 0x334155, 0x1e293b);
        grid.rotation.x = Math.PI / 2;
        scene.add(grid);

        scene.add(new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 1.2));

        const keyLight = new THREE.DirectionalLight(0xffffff, 1.7);
        keyLight.position.set(2, -3, 4);
        scene.add(keyLight);

        const fillLight = new THREE.DirectionalLight(0x93c5fd, 0.7);
        fillLight.position.set(-4, 2, 3);
        scene.add(fillLight);

        const initControls = async () => {
            const { OrbitControls } = await import('three/examples/jsm/controls/OrbitControls.js');
            if (disposed) return;

            const controls = new OrbitControls(camera, renderer.domElement);
            controls.enableDamping = true;
            controls.dampingFactor = 0.08;
            controls.rotateSpeed = 0.75;
            controls.zoomSpeed = 1.1;
            controls.panSpeed = 0.75;
            controls.autoRotate = false;
            controlsRef.current = controls;
        };
        initControls();

        const load = async () => {
            try {
                setLoading(true);
                setError(null);
                setStatus('Initializing CAD kernel...');

                const occt = await loadOcct();
                if (disposed) return;

                setStatus('Downloading STEP file...');
                const res = await apiFetch(resolveUrl(), { signal: abortController.signal });
                const buffer = await res.arrayBuffer();
                if (disposed) return;

                setStatus('Meshing STEP geometry...');
                await new Promise((resolve) => window.setTimeout(resolve, 0));

                const result = occt.ReadStepFile(new Uint8Array(buffer), null);
                if (disposed) return;

                if (!result.success || !result.meshes || result.meshes.length === 0) {
                    throw new Error('STEP import did not produce mesh geometry.');
                }

                const totalFaces = result.meshes.reduce((sum, mesh) => sum + Math.floor(mesh.index.array.length / 3), 0);
                const showEdges = totalFaces <= 150000;

                const root = new THREE.Group();
                root.name = filename;

                let vertices = 0;
                for (const meshData of result.meshes) {
                    vertices += meshData.attributes.position.array.length / 3;
                    root.add(buildMeshObject(meshData, showEdges));
                }

                if (modelRef.current) {
                    scene.remove(modelRef.current);
                    disposeObject(modelRef.current);
                }

                scene.add(root);
                modelRef.current = root;
                fitCameraToObject(root);
                setStats({
                    vertices: Math.floor(vertices),
                    faces: totalFaces,
                    meshes: result.meshes.length,
                    edgesShown: showEdges,
                });
                setLoading(false);
            } catch (err) {
                if (disposed || abortController.signal.aborted) return;
                console.error('Failed to load STEP file:', err);
                setError(err instanceof Error ? err.message : 'Failed to load STEP file.');
                setLoading(false);
            }
        };

        load();

        const animate = () => {
            frameRef.current = requestAnimationFrame(animate);
            controlsRef.current?.update();
            renderer.render(scene, camera);
        };
        animate();

        const handleResize = () => {
            if (!containerRef.current) return;
            const width = Math.max(containerRef.current.clientWidth, 1);
            const height = Math.max(containerRef.current.clientHeight, 1);
            camera.aspect = width / height;
            camera.updateProjectionMatrix();
            renderer.setSize(width, height);
        };

        const resizeObserver = new ResizeObserver(handleResize);
        resizeObserver.observe(container);

        return () => {
            disposed = true;
            abortController.abort();
            resizeObserver.disconnect();
            cancelAnimationFrame(frameRef.current);
            controlsRef.current?.dispose();
            renderer.dispose();
            if (renderer.domElement.parentNode === container) {
                container.removeChild(renderer.domElement);
            }
            disposeObject(scene);
            cameraRef.current = null;
            controlsRef.current = null;
            rendererRef.current = null;
            modelRef.current = null;
        };
    }, [fileUuid, filename, shareToken, shareSubPath, resolveUrl]);

    const handleResetView = () => {
        if (modelRef.current) {
            fitCameraToObject(modelRef.current);
        }
    };

    return (
        <div style={{ width: '100%', height: '100%', position: 'relative', minHeight: compact ? '250px' : '400px', background: '#0b1020' }}>
            <div
                ref={containerRef}
                style={{
                    width: '100%',
                    height: '100%',
                    borderRadius: compact ? 'var(--radius-2)' : '0',
                    overflow: 'hidden',
                    cursor: 'grab',
                }}
            />

            {loading && (
                <div style={{
                    position: 'absolute',
                    inset: 0,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 'var(--space-5)',
                    color: 'rgba(255,255,255,0.72)',
                    background: 'rgba(11, 16, 32, 0.86)',
                    backdropFilter: 'blur(8px)',
                }}>
                    <Loader2 size={32} color="#60a5fa" style={{ animation: 'spin 1s linear infinite' }} />
                    <span style={{ fontSize: 'var(--text-3)' }}>{status}</span>
                </div>
            )}

            {error && (
                <div style={{
                    position: 'absolute',
                    inset: 0,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 'var(--space-4)',
                    padding: 'var(--space-8)',
                    color: '#fca5a5',
                    background: 'rgba(11, 16, 32, 0.92)',
                    textAlign: 'center',
                }}>
                    <Box size={36} color="#ef4444" />
                    <div style={{ fontSize: 'var(--text-3)', maxWidth: '520px' }}>{error}</div>
                </div>
            )}

            {!loading && !error && (
                <>
                    <button
                        onClick={handleResetView}
                        title={t('preview.specialized.resetView')}
                        style={{
                            position: 'absolute',
                            top: '12px',
                            right: '12px',
                            background: 'rgba(0,0,0,0.52)',
                            border: '1px solid rgba(255,255,255,0.12)',
                            borderRadius: 'var(--radius-2)',
                            padding: 'var(--space-4)',
                            color: 'rgba(255,255,255,0.78)',
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            gap: 'var(--space-3)',
                            fontSize: 'var(--text-2)',
                        }}
                    >
                        <RotateCcw size={14} /> {t('preview.reset')}
                    </button>

                    {stats && !compact && (
                        <div style={{
                            position: 'absolute',
                            bottom: '12px',
                            left: '12px',
                            background: 'rgba(0,0,0,0.5)',
                            border: '1px solid rgba(255,255,255,0.1)',
                            borderRadius: 'var(--radius-2)',
                            padding: 'var(--space-3) var(--space-5)',
                            display: 'flex',
                            gap: 'var(--space-5)',
                            flexWrap: 'wrap',
                            fontSize: 'var(--text-2)',
                            color: 'rgba(255,255,255,0.62)',
                        }}>
                            <span>{stats.meshes.toLocaleString()} meshes</span>
                            <span>{stats.vertices.toLocaleString()} vertices</span>
                            <span>{stats.faces.toLocaleString()} faces</span>
                            {!stats.edgesShown && <span>{t('preview.specialized.edgesHidden')}</span>}
                        </div>
                    )}

                    <div style={{
                        position: 'absolute',
                        bottom: '12px',
                        right: '12px',
                        background: 'rgba(0,0,0,0.42)',
                        borderRadius: 'var(--radius-1)',
                        padding: 'var(--space-2) var(--space-4)',
                        fontSize: 'var(--text-1)',
                        color: 'rgba(255,255,255,0.4)',
                    }}>
                        {t('preview.specialized.dragRotateScrollZoom')}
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

export default StepPreview;
