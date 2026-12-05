import React, { useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import * as THREE from 'three';
import StatusPane from '../../../common/StatusPane';
import { disposeObject3D } from '../Common/disposeThreeScene';
import { createThreeHost } from '../Common/threeHost';
import { STAGE, hexToInt } from '../Common/viewerPalette';
import { fail, readAll, type Io } from './gameAsset/binary';
import { SOURCE_WIRE } from './gameAsset/palette';
import { parseBsp, parseQuakeMdl, parseVtf, type BspMap, type VtfInfo } from './gameAsset/source';
import type { Picture } from './gameAsset/wad';
import { useGameFile } from './gameAsset/useGameFile';
import styles from './SourceAssetPreview.module.css';

interface SourceAssetPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

type Loaded =
    | { kind: 'bsp'; map: BspMap }
    | { kind: 'mdl'; lines: Float32Array; info: [string, string][] }
    | { kind: 'vtf'; info: VtfInfo; picture: Picture | null };

async function loadSourceAsset(io: Io, ext: string): Promise<Loaded> {
    if (ext === 'bsp') return { kind: 'bsp', map: await parseBsp(io) };
    if (ext === 'vtf') return { kind: 'vtf', ...(await parseVtf(io)) };
    if (ext === 'mdl') return { kind: 'mdl', ...parseQuakeMdl(await readAll(io, 64 * 1024 * 1024)) };
    return fail(`unknown format .${ext}`);
}

/** Edges (or points) in Quake's Z-up space, orbited with the mouse. */
const Wireframe: React.FC<{ lines: Float32Array; points: Float32Array | null }> = ({ lines, points }) => {
    const hostRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const container = hostRef.current;
        if (!container) return;
        const camera = new THREE.PerspectiveCamera(50, 1, 1, 100000);
        camera.up.set(0, 0, 1);
        const host = createThreeHost(container, { camera, renderOnDemand: true });
        host.scene.background = new THREE.Color(hexToInt(STAGE.ground));
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(points ?? lines, 3));
        const object = points
            ? new THREE.Points(geometry, new THREE.PointsMaterial({ color: hexToInt(SOURCE_WIRE.point), size: 2, sizeAttenuation: false }))
            : new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: hexToInt(SOURCE_WIRE.line) }));
        host.scene.add(object);
        geometry.computeBoundingSphere();
        const sphere = geometry.boundingSphere ?? new THREE.Sphere();
        const r = Math.max(1, sphere.radius);
        camera.position.set(sphere.center.x + r * 1.2, sphere.center.y - r * 1.2, sphere.center.z + r * 0.9);
        camera.far = r * 20;
        camera.updateProjectionMatrix();
        host.controls?.target.copy(sphere.center);
        host.controls?.update();
        host.invalidate();
        return () => {
            disposeObject3D(object);
            host.dispose();
        };
    }, [lines, points]);
    return <div ref={hostRef} className={styles.scene} />;
};

const TextureCanvas: React.FC<{ picture: Picture }> = ({ picture }) => {
    const ref = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        const canvas = ref.current;
        const ctx = canvas?.getContext('2d');
        if (!canvas || !ctx) return;
        canvas.width = picture.width; canvas.height = picture.height;
        ctx.putImageData(new ImageData(picture.rgba, picture.width, picture.height), 0, 0);
    }, [picture]);
    return <canvas ref={ref} className={styles.texture} role="img" aria-label={`${picture.width}x${picture.height}`} />;
};

const SourceAssetPreview: React.FC<SourceAssetPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const ext = filename.toLowerCase().split('.').pop() ?? '';
    const load = useMemo(() => (io: Io) => loadSourceAsset(io, ext), [ext]);
    const file = useGameFile(fileUuid, shareToken, filename, load);
    if (file.error) return <StatusPane tone="error">{t('preview.gameAsset.error', { detail: file.error })}</StatusPane>;
    const loaded = file.value;
    if (file.loading || !loaded) return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;

    let note: string;
    let info: [string, string][];
    if (loaded.kind === 'bsp') {
        note = loaded.map.format;
        info = [['format', loaded.map.format], ['version', String(loaded.map.version)], ...loaded.map.counts.map(([k, v]) => [k, String(v)] as [string, string])];
    } else if (loaded.kind === 'mdl') {
        note = 'Quake MDL';
        info = loaded.info;
    } else {
        note = `VTF ${loaded.info.version} / ${loaded.info.width}x${loaded.info.height} / ${loaded.info.format}`;
        info = [['version', loaded.info.version], ['size', `${loaded.info.width}x${loaded.info.height}`], ['format', loaded.info.format], ['mipmaps', String(loaded.info.mipmaps)], ['frames', String(loaded.info.frames)], ['faces', String(loaded.info.faces)], ['flags', `0x${loaded.info.flags.toString(16)}`]];
    }
    const entities = loaded.kind === 'bsp' ? loaded.map.entities : [];
    const classCounts = new Map<string, number>();
    for (const e of entities) classCounts.set(e.classname ?? '?', (classCounts.get(e.classname ?? '?') ?? 0) + 1);

    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{note}</span>
            </div>
            <div className={`vw-shell--row ${styles.main}`}>
                {loaded.kind === 'bsp' && (loaded.map.lines.length > 0 || loaded.map.points !== null) && <Wireframe lines={loaded.map.lines} points={loaded.map.points} />}
                {loaded.kind === 'mdl' && <Wireframe lines={loaded.lines} points={null} />}
                {loaded.kind === 'vtf' && (
                    <div className={styles.picture}>
                        {loaded.picture ? <TextureCanvas picture={loaded.picture} /> : <p className={styles.note}>{t('preview.gameAsset.vtfFormat', { format: loaded.info.format })}</p>}
                    </div>
                )}
                <div className={`vw-scroll ${styles.side}`}>
                    <dl className="vw-kv">
                        {info.map(([k, v], i) => <React.Fragment key={i}><dt className="vw-kv-key">{k}</dt><dd className={`vw-kv-value ${styles.value}`}>{v}</dd></React.Fragment>)}
                    </dl>
                    {loaded.kind === 'bsp' && classCounts.size > 0 && (
                        <>
                            <h3 className="vw-section">{t('preview.gameAsset.entities')}</h3>
                            <table className="vw-table vw-table--numeric">
                                <tbody>
                                    {[...classCounts].sort((a, b) => b[1] - a[1]).slice(0, 60).map(([name, n]) => <tr key={name}><td>{name}</td><td>{n}</td></tr>)}
                                </tbody>
                            </table>
                        </>
                    )}
                    {loaded.kind === 'bsp' && entities.length > 0 && (
                        <table className="vw-table">
                            <thead><tr><th>classname</th><th>{t('preview.gameAsset.entityName')}</th></tr></thead>
                            <tbody>
                                {entities.slice(0, 200).map((e, i) => <tr key={i}><td>{e.classname ?? ''}</td><td>{e.targetname ?? e.model ?? e.origin ?? ''}</td></tr>)}
                            </tbody>
                        </table>
                    )}
                    {loaded.kind === 'bsp' && loaded.map.lines.length === 0 && <p className={styles.note}>{t('preview.gameAsset.bspPointsOnly')}</p>}
                </div>
            </div>
        </div>
    );
};

export default SourceAssetPreview;
