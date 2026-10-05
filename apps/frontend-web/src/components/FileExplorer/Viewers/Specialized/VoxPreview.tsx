import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { buildContentUrl } from '../Common/fileUrls';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';
import { STAGE, hexToInt } from '../Common/viewerPalette';
import { disposeThreeScene } from '../Common/disposeThreeScene';

// MagicaVoxel (.vox) viewer: minimal parser for the RIFF-style VOX format
// (SIZE / XYZI / RGBA chunks, multiple models), rendered as instanced cubes
// with Three.js OrbitControls.

interface VoxPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
    compact?: boolean;
}

interface VoxModel {
    sizeX: number;
    sizeY: number;
    sizeZ: number;
    voxels: Array<{ x: number; y: number; z: number; colorIndex: number }>;
}

interface VoxFile {
    models: VoxModel[];
    palette: number[]; // RGBA packed
}

// Default MagicaVoxel palette (generated the same way the reference
// implementation does when no RGBA chunk is present)
const buildDefaultPalette = (): number[] => {
    const palette: number[] = [0];
    const steps = [255, 204, 153, 102, 51, 0];
    for (const r of steps) for (const g of steps) for (const b of steps) {
        palette.push((r << 24) | (g << 16) | (b << 8) | 255);
    }
    while (palette.length < 256) palette.push(255);
    return palette;
};

const parseVox = (buffer: ArrayBuffer): VoxFile => {
    const view = new DataView(buffer);
    const magic = new TextDecoder().decode(new Uint8Array(buffer, 0, 4));
    if (magic !== 'VOX ') throw new Error('Not a VOX file');

    const models: VoxModel[] = [];
    let palette: number[] | null = null;
    let pendingSize: { x: number; y: number; z: number } | null = null;

    const readChunkId = (offset: number) => new TextDecoder().decode(new Uint8Array(buffer, offset, 4));

    let offset = 8; // magic + version
    const walk = (end: number) => {
        while (offset < end) {
            const id = readChunkId(offset);
            const contentSize = view.getUint32(offset + 4, true);
            const childrenSize = view.getUint32(offset + 8, true);
            const contentStart = offset + 12;

            if (id === 'MAIN') {
                offset = contentStart + contentSize;
                walk(contentStart + contentSize + childrenSize);
                continue;
            }

            if (id === 'SIZE') {
                pendingSize = {
                    x: view.getUint32(contentStart, true),
                    y: view.getUint32(contentStart + 4, true),
                    z: view.getUint32(contentStart + 8, true),
                };
            } else if (id === 'XYZI') {
                const count = view.getUint32(contentStart, true);
                const voxels: VoxModel['voxels'] = [];
                for (let i = 0; i < count; i++) {
                    const base = contentStart + 4 + i * 4;
                    voxels.push({
                        x: view.getUint8(base),
                        y: view.getUint8(base + 1),
                        z: view.getUint8(base + 2),
                        colorIndex: view.getUint8(base + 3),
                    });
                }
                models.push({
                    sizeX: pendingSize?.x || 0,
                    sizeY: pendingSize?.y || 0,
                    sizeZ: pendingSize?.z || 0,
                    voxels,
                });
                pendingSize = null;
            } else if (id === 'RGBA') {
                palette = [0];
                for (let i = 0; i < 255; i++) {
                    const base = contentStart + i * 4;
                    palette.push(
                        (view.getUint8(base) << 24)
                        | (view.getUint8(base + 1) << 16)
                        | (view.getUint8(base + 2) << 8)
                        | view.getUint8(base + 3)
                    );
                }
            }

            offset = contentStart + contentSize + childrenSize;
        }
    };
    walk(buffer.byteLength);

    if (models.length === 0) throw new Error('No voxel models found');
    return { models, palette: palette || buildDefaultPalette() };
};

const VoxPreview: React.FC<VoxPreviewProps> = ({ fileUuid, filename, shareToken, compact = false }) => {
    const { t } = useTranslation();
    const mountRef = useRef<HTMLDivElement>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [stats, setStats] = useState<{ voxels: number; models: number } | null>(null);

    useEffect(() => {
        let disposed = false;
        let cleanup: (() => void) | null = null;
        setLoading(true);
        setError(null);
        setStats(null);

        (async () => {
            try {
                const [THREE, { OrbitControls }, res] = await Promise.all([
                    import('three'),
                    import('three/examples/jsm/controls/OrbitControls.js'),
                    apiFetch(buildContentUrl(fileUuid, shareToken)),
                ]);
                const voxFile = parseVox(await res.arrayBuffer());
                const mount = mountRef.current;
                if (disposed || !mount) return;

                const width = mount.clientWidth || 400;
                const height = mount.clientHeight || 300;

                const scene = new THREE.Scene();
                // The floor the model is judged against, matching the
                // `.vw-stage` the canvas sits in. Fixed in every theme for the
                // reason the whole `--on-media-*` family is, and taken from
                // `viewerPalette` because a THREE.Color cannot read a custom
                // property.
                scene.background = new THREE.Color(hexToInt(STAGE.ground));

                const camera = new THREE.PerspectiveCamera(50, width / height, 0.1, 5000);
                const renderer = new THREE.WebGLRenderer({ antialias: true });
                renderer.setPixelRatio(window.devicePixelRatio);
                renderer.setSize(width, height);
                mount.appendChild(renderer.domElement);

                // Neutral white lighting: this is how the voxel palette is lit,
                // i.e. part of the render rather than app chrome, so it does
                // not follow the theme.
                scene.add(new THREE.AmbientLight(0xffffff, 0.7));
                const directional = new THREE.DirectionalLight(0xffffff, 1.4);
                directional.position.set(1, 2, 1.5);
                scene.add(directional);

                // Merge all models; VOX is Z-up, Three.js is Y-up
                const cube = new THREE.BoxGeometry(1, 1, 1);
                const material = new THREE.MeshLambertMaterial();
                let totalVoxels = 0;
                voxFile.models.forEach(model => { totalVoxels += model.voxels.length; });

                const instanced = new THREE.InstancedMesh(cube, material, totalVoxels);
                const matrix = new THREE.Matrix4();
                const color = new THREE.Color();
                let instanceIndex = 0;
                let modelOffsetX = 0;

                voxFile.models.forEach(model => {
                    const centerX = model.sizeX / 2;
                    const centerY = model.sizeY / 2;
                    const centerZ = model.sizeZ / 2;
                    model.voxels.forEach(voxel => {
                        matrix.setPosition(
                            modelOffsetX + voxel.x - centerX,
                            voxel.z - centerZ,
                            -(voxel.y - centerY)
                        );
                        instanced.setMatrixAt(instanceIndex, matrix);
                        const rgba = voxFile.palette[voxel.colorIndex] ?? 0xffffffff;
                        color.setRGB(((rgba >>> 24) & 255) / 255, ((rgba >>> 16) & 255) / 255, ((rgba >>> 8) & 255) / 255);
                        instanced.setColorAt(instanceIndex, color);
                        instanceIndex++;
                    });
                    modelOffsetX += model.sizeX + 4;
                });
                instanced.instanceMatrix.needsUpdate = true;
                if (instanced.instanceColor) instanced.instanceColor.needsUpdate = true;
                scene.add(instanced);

                // Frame the content
                const box = new THREE.Box3().setFromObject(instanced);
                const size = box.getSize(new THREE.Vector3());
                const center = box.getCenter(new THREE.Vector3());
                const maxDim = Math.max(size.x, size.y, size.z) || 10;
                camera.position.set(center.x + maxDim * 1.2, center.y + maxDim * 0.9, center.z + maxDim * 1.2);
                camera.lookAt(center);

                // Scene furniture rather than part of the model, so it takes
                // the shared grid pair from `viewerPalette` instead of a sixth
                // hand-picked one.
                const grid = new THREE.GridHelper(Math.ceil(maxDim * 2), Math.ceil(maxDim * 2 / 4), hexToInt(STAGE.gridMajor), hexToInt(STAGE.gridMinor));
                grid.position.y = box.min.y;
                scene.add(grid);

                const controls = new OrbitControls(camera, renderer.domElement);
                controls.target.copy(center);
                controls.enableDamping = true;
                controls.autoRotate = true;
                controls.autoRotateSpeed = 1.2;
                controls.update();

                let raf = 0;
                const animate = () => {
                    raf = requestAnimationFrame(animate);
                    controls.update();
                    renderer.render(scene, camera);
                };
                animate();

                const onResize = () => {
                    const w = mount.clientWidth || width;
                    const h = mount.clientHeight || height;
                    camera.aspect = w / h;
                    camera.updateProjectionMatrix();
                    renderer.setSize(w, h);
                };
                const resizeObserver = new ResizeObserver(onResize);
                resizeObserver.observe(mount);

                cleanup = () => {
                    cancelAnimationFrame(raf);
                    resizeObserver.disconnect();
                    // The instanced mesh's buffers, the grid, and the WebGL
                    // context, which renderer.dispose() alone left to GC.
                    disposeThreeScene(scene, renderer, controls);
                };

                setStats({ voxels: totalVoxels, models: voxFile.models.length });
                setLoading(false);
            } catch (e) {
                if (!disposed) {
                    setError(e instanceof Error ? e.message : String(e));
                    setLoading(false);
                }
            }
        })();

        return () => {
            disposed = true;
            cleanup?.();
        };
    }, [fileUuid, shareToken]);

    return (
        // The voxels are drawn in the file's own palette, so this rectangle is a
        // media stage: its ground is the fixed `STAGE.ground` the scene above
        // clears to, and the stats plate floating on it draws from the
        // `--on-media-*` family rather than `--text-muted`, which inverts to
        // near-black over the render. `.vw-shell` supplies only the "fill the
        // slot" box that `.vw-stage` does not carry on its own.
        <div className="vw-shell vw-stage">
            {loading && <StatusPane tone="loading" overlay onMedia>{t('preview.loadingPreview')}</StatusPane>}
            {error && <StatusPane tone="error" overlay onMedia>{error}</StatusPane>}
            {!compact && stats && (
                <div className="vw-plate vw-plate--top-left vw-plate-dim">
                    {filename} · {t('preview.vox.stats', '{{voxels}} ボクセル / {{models}} モデル', { voxels: stats.voxels.toLocaleString(), models: stats.models })}
                </div>
            )}
            <div ref={mountRef} style={{ width: '100%', height: '100%' }} />
        </div>
    );
};

export default VoxPreview;
