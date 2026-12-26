import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';
import { STAGE, hexToInt } from '../Common/viewerPalette';
import { parseVox, voxGridFor, voxPlacements } from './voxParser';
import styles from './VoxPreview.module.css';
import { useContentUrl } from '../Common/ShareContext';
import { cameraFor, viewDirection } from '../Common/viewDirection';

// MagicaVoxel (.vox) viewer: minimal parser for the RIFF-style VOX format
// (SIZE / XYZI / RGBA chunks, multiple models), rendered as instanced cubes
// with Three.js OrbitControls.

interface VoxPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    /** Which way to look at the voxels (`PreviewOpenAt.view`: `front`, `top`, `iso`, …). */
    view?: string;
    /** Hold still: no turning by itself (the page the chat draws a file in). */
    still?: boolean;
}

const VoxPreview: React.FC<VoxPreviewProps> = ({ fileUuid, filename, shareToken, view, still = false }) => {
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const { t } = useTranslation();
    const mountRef = useRef<HTMLDivElement>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [stats, setStats] = useState<{ voxels: number; models: number; truncated: boolean } | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        let cleanup: (() => void) | null = null;
        setLoading(true);
        setError(null);
        setStats(null);

        (async () => {
            try {
                const [THREE, { createThreeHost }, res] = await Promise.all([
                    import('three'),
                    import('../Common/threeHost'),
                    apiFetch(contentUrl, { signal }),
                ]);
                const voxFile = parseVox(await res.arrayBuffer());
                const mount = mountRef.current;
                if (signal.aborted || !mount) return;

                const host = createThreeHost(mount, {
                    camera: new THREE.PerspectiveCamera(50, (mount.clientWidth || 400) / (mount.clientHeight || 300), 0.1, 5000),
                });
                const { scene, camera } = host;
                const controls = host.controls!;
                // The floor the model is judged against, matching the
                // `.vw-stage` the canvas sits in. Fixed in every theme for the
                // reason the whole `--on-media-*` family is, and taken from
                // `viewerPalette` because a THREE.Color cannot read a custom
                // property.
                scene.background = new THREE.Color(hexToInt(STAGE.ground));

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
                const looked = cameraFor(view, [center.x, center.y, center.z], [camera.position.x, camera.position.y, camera.position.z]);
                if (looked) camera.position.set(...looked);
                camera.lookAt(center);

                // Scene furniture rather than part of the model, so it takes
                // the shared grid pair from `viewerPalette` instead of a sixth
                // hand-picked one.
                const grid = new THREE.GridHelper(gridSize, gridDivisions, hexToInt(STAGE.gridMajor), hexToInt(STAGE.gridMinor));
                grid.position.y = box.min.y;
                scene.add(grid);

                controls.target.copy(center);
                controls.enableDamping = true;
                // A view asked for, or a still picture, is not turned away from.
                controls.autoRotate = !still && !viewDirection(view);
                controls.autoRotateSpeed = 1.2;
                controls.update();

                // The instanced mesh's buffers, the grid, and the WebGL context.
                cleanup = host.dispose;

                setStats({ voxels: totalVoxels, models: voxFile.models.length, truncated: voxFile.truncated });
                setLoading(false);
            } catch (e) {
                if (!signal.aborted) {
                    setError(e instanceof Error ? e.message : String(e));
                    setLoading(false);
                }
            }
        })();

        return () => {
            controller.abort();
            cleanup?.();
        };
    }, [contentUrl, view, still]);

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
            {stats && (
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
