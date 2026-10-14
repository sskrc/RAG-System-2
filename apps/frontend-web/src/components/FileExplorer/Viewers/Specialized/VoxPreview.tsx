import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { buildContentUrl } from '../Common/fileUrls';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';
import { STAGE, hexToInt } from '../Common/viewerPalette';
import { disposeThreeScene } from '../Common/disposeThreeScene';
import { parseVox, voxGridFor, voxPlacements } from './voxParser';
import styles from './VoxPreview.module.css';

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

const VoxPreview: React.FC<VoxPreviewProps> = ({ fileUuid, filename, shareToken, compact = false }) => {
    const { t } = useTranslation();
    const mountRef = useRef<HTMLDivElement>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [stats, setStats] = useState<{ voxels: number; models: number; truncated: boolean } | null>(null);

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
                const placements = voxPlacements(voxFile.models);

                voxFile.models.forEach((model, modelIndex) => {
                    const { offsetX: modelOffsetX, centerX, centerY, centerZ } = placements[modelIndex];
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
                });
                instanced.instanceMatrix.needsUpdate = true;
                if (instanced.instanceColor) instanced.instanceColor.needsUpdate = true;
                scene.add(instanced);

                // Frame the content
                const box = new THREE.Box3().setFromObject(instanced);
                const center = box.getCenter(new THREE.Vector3());
                // The same box worked out from the positions, so the grid's
                // divisions are bounded however far apart the file sets its
                // models (SE-72).
                const { maxDim, size: gridSize, divisions: gridDivisions } = voxGridFor(voxFile);
                camera.far = Math.max(camera.far, maxDim * 4);
                camera.updateProjectionMatrix();
                camera.position.set(center.x + maxDim * 1.2, center.y + maxDim * 0.9, center.z + maxDim * 1.2);
                camera.lookAt(center);

                // Scene furniture rather than part of the model, so it takes
                // the shared grid pair from `viewerPalette` instead of a sixth
                // hand-picked one.
                const grid = new THREE.GridHelper(gridSize, gridDivisions, hexToInt(STAGE.gridMajor), hexToInt(STAGE.gridMinor));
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

                setStats({ voxels: totalVoxels, models: voxFile.models.length, truncated: voxFile.truncated });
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
                    {filename} · {t('preview.vox.stats', { voxels: stats.voxels.toLocaleString(), models: stats.models })}
                    {stats.truncated && <span className="vw-plate-warning"> · {t('preview.vox.clipped')}</span>}
                </div>
            )}
            <div ref={mountRef} className={styles.sceneMount} />
        </div>
    );
};

export default VoxPreview;
