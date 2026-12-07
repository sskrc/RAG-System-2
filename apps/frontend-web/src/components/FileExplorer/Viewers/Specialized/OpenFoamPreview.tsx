import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Boxes } from 'lucide-react';
import { STAGE, hexToInt } from '../Common/viewerPalette';
import { createThreeHost, type ThreeHost } from '../Common/threeHost';
import { FolderFileTooLarge, useFolderReader } from '../Common/useFolderReader';
import {
    FoamError, buildMesh, isTimeName, openFaces, parseBoundary, parsePoints, parseSettings,
    type FoamMesh,
} from './openFoam/mesh';
import { PATCH_COLORS, patchCss } from './openFoam/palette';
import styles from './OpenFoamPreview.module.css';

// An OpenFOAM case, opened by its `.foam` marker (the empty file ParaView opens
// the case by, kept in the case folder): the boundary patches of
// `constant/polyMesh` drawn as lines, the settings of `system/controlDict`,
// and the time directories with the fields each holds. The files are read as
// the files next to the marker, so a share shows no more of the case than it
// shares. Cell data (the fields' values) is not read.

interface OpenFoamPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
    /** The inode number of the case folder (the folder holding the marker). */
    siblingsIno?: number;
}

const MESH_BYTES_MAX = 160 * 1024 * 1024;
const TIMES_SHOWN = 60;

interface Case {
    mesh: FoamMesh | null;
    meshError?: string;
    settings: [string, string][];
    times: { name: string; fields: string[] }[];
}

type Loaded = { key: string; data?: Case; error?: string };

const OpenFoamPreview: React.FC<OpenFoamPreviewProps> = ({ fileUuid, filename, shareToken, shareParentUuid, siblingsIno }) => {
    const { t } = useTranslation();
    const reader = useFolderReader({ fileUuid, shareToken, shareParentUuid, listIno: siblingsIno, isFolder: false });
    const key = `${fileUuid}\n${shareToken ?? ''}`;
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    const [hidden, setHidden] = useState<{ key: string; names: Set<string> } | null>(null);
    const [glError, setGlError] = useState(false);
    const hostRef = useRef<HTMLDivElement>(null);
    const threeRef = useRef<ThreeHost<THREE.PerspectiveCamera> | null>(null);
    const groupRef = useRef<THREE.Group | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        void (async () => {
            try {
                const settingsText = await reader.readText('system/controlDict', { signal });
                const boundary = await reader.readBytes('constant/polyMesh/boundary', { signal, maxBytes: 8 * 1024 * 1024 });
                if (settingsText === null && !boundary) {
                    if (!signal.aborted) setLoaded({ key, error: t('preview.openFoam.notCase') });
                    return;
                }
                let mesh: FoamMesh | null = null;
                let meshError: string | undefined;
                try {
                    const [points, faces] = await Promise.all([
                        reader.readBytes('constant/polyMesh/points', { signal, maxBytes: MESH_BYTES_MAX }),
                        reader.readBytes('constant/polyMesh/faces', { signal, maxBytes: MESH_BYTES_MAX }),
                    ]);
                    if (!points || !faces || !boundary) meshError = t('preview.openFoam.noMesh');
                    else mesh = buildMesh(parsePoints(points), openFaces(faces), parseBoundary(boundary));
                } catch (e) {
                    if (signal.aborted) return;
                    meshError = e instanceof FolderFileTooLarge || (e instanceof FoamError && e.message === 'tooLarge')
                        ? t('preview.openFoam.tooLarge')
                        : t('preview.openFoam.meshUnreadable');
                }
                const root = await reader.list('', signal);
                const timeDirs = root.filter((e) => e.isDir && isTimeName(e.name)).sort((a, b) => Number(a.name) - Number(b.name));
                const times: Case['times'] = [];
                for (const dir of timeDirs.slice(0, TIMES_SHOWN)) {
                    const files = await reader.list(dir.name, signal);
                    times.push({ name: dir.name, fields: files.filter((f) => !f.isDir).map((f) => f.name) });
                }
                if (!signal.aborted) setLoaded({ key, data: { mesh, meshError, settings: settingsText ? parseSettings(settingsText) : [], times } });
            } catch (e) {
                if (!signal.aborted) setLoaded({ key, error: e instanceof Error ? e.message : String(e) });
            }
        })();
        return () => controller.abort();
    }, [key, reader, t]);

    const current = loaded?.key === key ? loaded : null;
    const data = current?.data;
    const mesh = data?.mesh ?? null;
    const hiddenNames = useMemo(() => (hidden?.key === key ? hidden.names : new Set<string>()), [hidden, key]);

    useEffect(() => {
        const host = hostRef.current;
        if (!host || !mesh) return;
        let three: ThreeHost<THREE.PerspectiveCamera>;
        try {
            three = createThreeHost(host, { camera: new THREE.PerspectiveCamera(45, Math.max(host.clientWidth, 1) / Math.max(host.clientHeight, 1), 0.01, 1e6), renderOnDemand: true });
        } catch {
            queueMicrotask(() => setGlError(true));
            return;
        }
        three.scene.background = new THREE.Color(hexToInt(STAGE.ground));
        const group = new THREE.Group();
        const geometryPositions = new THREE.BufferAttribute(mesh.positions, 3);
        mesh.patches.forEach((patch, index) => {
            const edges = mesh.patchEdges[index];
            if (!edges || edges.length === 0) return;
            const geometry = new THREE.BufferGeometry();
            geometry.setAttribute('position', geometryPositions);
            geometry.setIndex(new THREE.BufferAttribute(edges, 1));
            const lines = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: PATCH_COLORS[index % PATCH_COLORS.length] }));
            lines.name = patch.name;
            group.add(lines);
        });
        three.scene.add(group);
        const box = new THREE.Box3();
        group.children.forEach((child) => {
            const lines = child as THREE.LineSegments;
            lines.geometry.computeBoundingBox();
            if (lines.geometry.boundingBox) box.union(lines.geometry.boundingBox);
        });
        if (!box.isEmpty()) {
            const size = box.getSize(new THREE.Vector3());
            const center = box.getCenter(new THREE.Vector3());
            const dim = Math.max(size.x, size.y, size.z, 1e-9);
            const dist = (dim / (2 * Math.tan(THREE.MathUtils.degToRad(three.camera.fov) / 2))) * 1.7;
            three.camera.near = dim / 10000;
            three.camera.far = dim * 10000;
            three.camera.up.set(0, 0, 1);
            three.camera.position.set(center.x + dist, center.y - dist * 1.1, center.z + dist * 0.7);
            three.camera.lookAt(center);
            three.camera.updateProjectionMatrix();
            three.controls!.target.copy(center);
            three.controls!.update();
        }
        three.invalidate();
        threeRef.current = three;
        groupRef.current = group;
        return () => {
            three.dispose();
            threeRef.current = null;
            groupRef.current = null;
        };
    }, [mesh]);

    useEffect(() => {
        groupRef.current?.children.forEach((child) => { child.visible = !hiddenNames.has(child.name); });
        threeRef.current?.invalidate();
    }, [hiddenNames, mesh]);

    if (!current) {
        return <div className="status-pane status-pane--stacked"><span>{t('preview.loadingPreview')}</span></div>;
    }
    if (!data) {
        return (
            <div className="status-pane status-pane--stacked status-pane--padded status-pane--error">
                <AlertCircle size={32} />
                <span>{current.error}</span>
            </div>
        );
    }
    const toggle = (name: string) => {
        const next = new Set(hiddenNames);
        if (next.has(name)) next.delete(name);
        else next.add(name);
        setHidden({ key, names: next });
    };
    return (
        <div className="vw-shell vw-shell--row">
            <div className="vw-panel vw-panel--left vw-panel--stack">
                <div className="vw-scroll">
                    <div className="vw-section">
                        <Boxes size={14} />
                        {filename}
                    </div>
                    {mesh && (
                        <div className="vw-note">{t('preview.openFoam.meshSummary', { points: mesh.pointCount.toLocaleString('en-US'), faces: mesh.faceCount.toLocaleString('en-US') })}</div>
                    )}
                    {mesh?.thinned && <div className="vw-note">{t('preview.openFoam.thinned')}</div>}
                    {data.meshError && <div className="vw-note">{data.meshError}</div>}
                    {mesh && <div className="vw-section">{t('preview.openFoam.patches')}</div>}
                    {mesh?.patches.map((patch, index) => (
                        <button
                            key={patch.name}
                            type="button"
                            aria-pressed={!hiddenNames.has(patch.name)}
                            onClick={() => toggle(patch.name)}
                            className={`vw-row${hiddenNames.has(patch.name) ? '' : ' is-active'}`}
                            title={patch.type}
                        >
                            <span className={styles.swatch} style={{ background: patchCss(index) }} />
                            <span className="vw-row-name">{patch.name}</span>
                            <span className={styles.count}>{patch.nFaces.toLocaleString('en-US')}</span>
                        </button>
                    ))}
                    {data.times.length > 0 && <div className="vw-section">{t('preview.openFoam.times', { count: data.times.length })}</div>}
                    <table className="vw-table">
                        <tbody>
                            {data.times.map((time) => (
                                <tr key={time.name}><th>{time.name}</th><td>{time.fields.join(', ')}</td></tr>
                            ))}
                        </tbody>
                    </table>
                    {data.settings.length > 0 && <div className="vw-section">{t('preview.openFoam.controlDict')}</div>}
                    <table className={`vw-table ${styles.settings}`}>
                        <tbody>
                            {data.settings.map(([k, v]) => <tr key={k}><th>{k}</th><td>{v}</td></tr>)}
                        </tbody>
                    </table>
                </div>
            </div>
            <div className={styles.stage}>
                {mesh && !glError && <div ref={hostRef} className={styles.host} />}
                {mesh && glError && <div className="status-pane status-pane--stacked status-pane--padded"><span>{t('preview.openFoam.noGl')}</span></div>}
                {!mesh && <div className="status-pane status-pane--stacked status-pane--padded"><span>{data.meshError}</span></div>}
            </div>
        </div>
    );
};

export default OpenFoamPreview;
