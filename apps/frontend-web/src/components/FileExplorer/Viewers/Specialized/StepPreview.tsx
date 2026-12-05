import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import * as THREE from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Box, RotateCcw } from 'lucide-react';
import { importStep, type StepMesh } from './stepImport';
import { occtFormatOf } from './model3dExtra/occtFormat';
import { readFcstd, type FcstdNode } from './model3dExtra/fcstd';
import FcstdTree from './model3dExtra/FcstdTree';
import { STAGE, hexToInt } from '../Common/viewerPalette';
import { createThreeHost } from '../Common/threeHost';
import StatusPane from '../../../common/StatusPane';
import { apiFetch } from '../../../../lib/api';
import styles from './StepPreview.module.css';
import { useContentUrl } from '../Common/ShareContext';

interface StepPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    /** The file's bytes in hand (the gzip wrapper's payload); read from the server otherwise. */
    bytes?: Uint8Array;
}

interface MeshStats {
    vertices: number;
    faces: number;
    meshes: number;
    edgesShown: boolean;
}

/**
 * The kernel gives an IGES shape that declares no colour (colour number 0, most files) pure black, on
 * the shape and on every face, which is a solid black cube on this viewer's dark ground. For IGES a
 * colour of exactly black is taken as not declared, and the grey below stands in for it.
 */
const declaredColor = (color: number[] | null | undefined, blackIsUnset: boolean): number[] | null => {
    if (!color) return null;
    return blackIsUnset && color[0] === 0 && color[1] === 0 && color[2] === 0 ? null : color;
};

const buildMeshObject = (meshData: StepMesh, showEdges: boolean, blackIsUnset: boolean) => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(meshData.position, 3));

    const indexArray = meshData.index;
    geometry.setIndex(new THREE.BufferAttribute(indexArray, 1));

    if (meshData.normal) {
        geometry.setAttribute('normal', new THREE.BufferAttribute(meshData.normal, 3));
    } else {
        geometry.computeVertexNormals();
    }

    // Everything from here to the end of this function is the model's own
    // appearance, not viewer chrome. A STEP file carries colours per shape and
    // per BREP face, and 0xb8c4d8 is the machined-steel grey a shape that
    // declares none falls back to; the metalness/roughness pair is how the
    // solid is shaded. Drawing data, so none of it follows the app's theme.
    const shapeColor = declaredColor(meshData.color, blackIsUnset);
    const defaultColor = shapeColor
        ? new THREE.Color(shapeColor[0], shapeColor[1], shapeColor[2])
        : new THREE.Color(0xb8c4d8);

    const materials: THREE.MeshStandardMaterial[] = [
        new THREE.MeshStandardMaterial({
            color: defaultColor,
            metalness: 0.12,
            roughness: 0.48,
            side: THREE.DoubleSide,
        }),
    ];

    const faceColors = meshData.brepFaces;
    if (faceColors.length > 0) {
        for (const faceColor of faceColors) {
            const declared = declaredColor(faceColor.color, blackIsUnset);
            const color = declared ? new THREE.Color(declared[0], declared[1], declared[2]) : defaultColor;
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
        // The edge pass belongs to the render of the solid - a dark line drawn
        // along its own sharp edges - rather than being something the viewer
        // lays over it, so this literal stays with the materials above.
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

const StepPreview: React.FC<StepPreviewProps> = ({ fileUuid, filename, shareToken, bytes: givenBytes }) => {
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const { t } = useTranslation();
    const containerRef = useRef<HTMLDivElement>(null);
    const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
    const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
    const controlsRef = useRef<OrbitControls | null>(null);
    const modelRef = useRef<THREE.Object3D | null>(null);
    const [loading, setLoading] = useState(true);
    const [status, setStatus] = useState('Downloading STEP file...');
    const [error, setError] = useState<string | null>(null);
    const [stats, setStats] = useState<MeshStats | null>(null);
    // A FreeCAD document's object tree (the other formats have none).
    const [fcstdNodes, setFcstdNodes] = useState<FcstdNode[] | null>(null);

    const resolveUrl = useCallback(() => contentUrl, [contentUrl]);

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

        const host = createThreeHost(container, {
            camera: new THREE.PerspectiveCamera(
                45,
                Math.max(container.clientWidth, 1) / Math.max(container.clientHeight, 1),
                0.1,
                100000
            ),
            renderer: { alpha: true },
        });
        const { scene, camera, renderer } = host;
        const controls = host.controls!;
        // The same ground `.vw-stage` paints behind the canvas. The WebGL clear
        // colour and the element's own background used to be two hand-matched
        // near-blacks; both now come from `--media-ground`, which is fixed
        // across themes because a model, like an image, is judged against a
        // constant. A THREE.Color cannot read a custom property, which is what
        // `viewerPalette` exists for.
        scene.background = new THREE.Color(hexToInt(STAGE.ground));

        camera.up.set(0, 0, 1);
        camera.position.set(120, -160, 100);
        cameraRef.current = camera;

        renderer.outputColorSpace = THREE.SRGBColorSpace;
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = 1.08;
        rendererRef.current = renderer;

        // The floor grid is scene furniture rather than part of the modelled
        // part, so it takes the shared pair instead of a sixth hand-picked one.
        const grid = new THREE.GridHelper(200, 20, hexToInt(STAGE.gridMajor), hexToInt(STAGE.gridMinor));
        grid.rotation.x = Math.PI / 2;
        scene.add(grid);

        // The lighting rig - a cool sky/ground bounce, a white key, a blue fill -
        // is how the model is rendered, so these are drawing data too.
        scene.add(new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 1.2));

        const keyLight = new THREE.DirectionalLight(0xffffff, 1.7);
        keyLight.position.set(2, -3, 4);
        scene.add(keyLight);

        const fillLight = new THREE.DirectionalLight(0x93c5fd, 0.7);
        fillLight.position.set(-4, 2, 3);
        scene.add(fillLight);

        controls.enableDamping = true;
        controls.dampingFactor = 0.08;
        controls.rotateSpeed = 0.75;
        controls.zoomSpeed = 1.1;
        controls.panSpeed = 0.75;
        controls.autoRotate = false;
        controlsRef.current = controls;

        const load = async () => {
            try {
                setLoading(true);
                setError(null);
                setStatus('Downloading STEP file...');
                // importStep hands the buffer to the worker, so given bytes go as a copy.
                const buffer = givenBytes
                    ? givenBytes.slice().buffer
                    : await (await apiFetch(resolveUrl(), { signal: abortController.signal })).arrayBuffer();
                if (disposed) return;

                // The CAD kernel itself loads in the worker, with the first file.
                setStatus('Meshing STEP geometry...');
                // IGES and B-rep files go through the same kernel; a FreeCAD file is a zip of B-rep shapes.
                const format = occtFormatOf(filename);
                let meshes: StepMesh[];
                let treeOnly = false;
                if (format === 'fcstd') {
                    const document = readFcstd(new Uint8Array(buffer));
                    setFcstdNodes(document.nodes);
                    meshes = [];
                    for (const shape of document.shapes) {
                        meshes.push(...await importStep(shape.slice().buffer, 'brep'));
                        if (disposed) return;
                    }
                    treeOnly = meshes.length === 0;
                } else {
                    setFcstdNodes(null);
                    meshes = await importStep(buffer, format);
                }
                if (disposed) return;

                if (treeOnly) {
                    setLoading(false);
                    return;
                }
                if (meshes.length === 0) {
                    throw new Error('STEP import did not produce mesh geometry.');
                }

                const totalFaces = meshes.reduce((sum, mesh) => sum + Math.floor(mesh.index.length / 3), 0);
                const showEdges = totalFaces <= 150000;

                const root = new THREE.Group();
                root.name = filename;

                let vertices = 0;
                for (const meshData of meshes) {
                    vertices += meshData.position.length / 3;
                    root.add(buildMeshObject(meshData, showEdges, format === 'iges'));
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
                    meshes: meshes.length,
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

        return () => {
            disposed = true;
            abortController.abort();
            // The model, the grid and the WebGL context (threeHost.ts).
            host.dispose();
            cameraRef.current = null;
            controlsRef.current = null;
            rendererRef.current = null;
            modelRef.current = null;
        };
    }, [fileUuid, filename, shareToken, resolveUrl, givenBytes]);

    const handleResetView = () => {
        if (modelRef.current) {
            fitCameraToObject(modelRef.current);
        }
    };

    return (
        /* The whole viewer is one media stage: what fills it is the model's own
           render, so the ground stays fixed across themes and every control
           floating on it is on-media rather than chrome. */
        <div
            className={`vw-stage vw-stage--grab ${styles.viewerStage}`}
        >
            <div
                ref={containerRef}
                className={styles.sceneMount}
            />

            {loading && <StatusPane tone="loading" overlay onMedia>{status}</StatusPane>}

            {/* The cube rather than the default alert: a STEP that fails to mesh
                has failed as a solid, and the icon is what says which viewer is
                reporting. */}
            {error && <StatusPane tone="error" overlay onMedia icon={<Box size={36} />}>{error}</StatusPane>}

            {!loading && !error && (
                <>
                    {fcstdNodes && <FcstdTree nodes={fcstdNodes} drawn={stats !== null} />}
                    {/* A plate around the button rather than the button alone: an
                        unfilled control disappears against an arbitrarily lit
                        render, which is the fill the hand-written version had. */}
                    <div className={`vw-plate vw-plate--top-right ${styles.resetPlate}`}>
                        <button
                            onClick={handleResetView}
                            title={t('preview.specialized.resetView')}
                            className="vw-media-btn"
                        >
                            <RotateCcw size={14} /> {t('preview.reset')}
                        </button>
                    </div>

                    {stats && (
                        <div className={`vw-plate vw-plate--bottom-left vw-plate-dim ${styles.statsPlate}`}>
                            <span>{stats.meshes.toLocaleString()} meshes</span>
                            <span>{stats.vertices.toLocaleString()} vertices</span>
                            <span>{stats.faces.toLocaleString()} faces</span>
                            {!stats.edgesShown && <span>{t('preview.specialized.edgesHidden')}</span>}
                        </div>
                    )}

                    <div className="vw-plate vw-plate--bottom-right vw-hint">
                        {t('preview.specialized.dragRotateScrollZoom')}
                    </div>
                </>
            )}
        </div>
    );
};

export default StepPreview;
