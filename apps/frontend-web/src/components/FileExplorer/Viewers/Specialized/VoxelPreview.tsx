import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import * as THREE from 'three';
import StatusPane from '../../../common/StatusPane';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { disposeObject3D } from '../Common/disposeThreeScene';
import { createThreeHost } from '../Common/threeHost';
import { STAGE, hexToInt } from '../Common/viewerPalette';
import { readAll, type Io } from './gameAsset/binary';
import {
    blockCounts, nbtTree, parseNbt, parseRegion, readChunk, voxelsFromNbt, MAX_NBT_BYTES,
    type Chunk, type Voxels,
} from './gameAsset/nbt';
import type { TreeNode } from './gameAsset/report';
import { buildVoxelMesh } from './gameAsset/voxelMesh';
import { useGameFile } from './gameAsset/useGameFile';
import TreeView from './TreeView';
import styles from './VoxelPreview.module.css';

interface VoxelPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

type Loaded =
    | { kind: 'nbt'; tree: TreeNode }
    | { kind: 'voxels'; tree: TreeNode; voxels: Voxels; counts: [string, number][] }
    | { kind: 'region'; chunks: Chunk[] };

async function loadVoxelFile(io: Io, ext: string): Promise<Loaded> {
    if (ext === 'mca') return { kind: 'region', chunks: await parseRegion(io) };
    const { name, root } = parseNbt(await readAll(io, MAX_NBT_BYTES));
    const tree = nbtTree(name, root);
    if (ext === 'nbt') return { kind: 'nbt', tree };
    const voxels = voxelsFromNbt(root);
    return { kind: 'voxels', tree, voxels, counts: blockCounts(voxels) };
}

const COUNT_ROWS = 40;

/** The boxes of a schematic, orbited with the mouse. */
const VoxelScene: React.FC<{ voxels: Voxels; onCapped: (capped: boolean) => void }> = ({ voxels, onCapped }) => {
    const hostRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const container = hostRef.current;
        if (!container) return;
        const host = createThreeHost(container, { camera: new THREE.PerspectiveCamera(50, 1, 0.1, 5000), renderOnDemand: true });
        host.scene.background = new THREE.Color(hexToInt(STAGE.ground));
        host.scene.add(new THREE.AmbientLight(hexToInt(STAGE.ink), 0.9));
        const sun = new THREE.DirectionalLight(hexToInt(STAGE.ink), 1.1);
        sun.position.set(-1, 2, 1.5);
        host.scene.add(sun);
        const built = buildVoxelMesh(voxels);
        host.scene.add(built.mesh);
        onCapped(built.capped);
        const center = built.size.clone().multiplyScalar(0.5);
        const radius = Math.max(4, built.size.length());
        host.camera.position.set(center.x + radius * 0.8, center.y + radius * 0.7, center.z + radius * 0.8);
        host.camera.far = radius * 20;
        host.camera.updateProjectionMatrix();
        host.controls?.target.copy(center);
        host.controls?.update();
        host.invalidate();
        return () => {
            disposeObject3D(built.mesh);
            host.dispose();
        };
    }, [voxels, onCapped]);
    return <div ref={hostRef} className={styles.scene} />;
};

type Tab = 'blocks' | 'tags';

const RegionView: React.FC<{ io: Io; chunks: Chunk[]; filename: string }> = ({ io, chunks, filename }) => {
    const { t } = useTranslation();
    const [selected, setSelected] = useState<Chunk | null>(null);
    const [tree, setTree] = useState<{ index: number; node?: TreeNode; error?: string } | null>(null);
    const m = /r\.(-?\d+)\.(-?\d+)\./.exec(filename);
    const rx = m ? Number(m[1]) : null, rz = m ? Number(m[2]) : null;
    useEffect(() => {
        if (!selected) return;
        let cancelled = false;
        readChunk(io, selected).then(
            ({ name, root }) => { if (!cancelled) setTree({ index: selected.index, node: nbtTree(name, root) }); },
            (e: unknown) => { if (!cancelled) setTree({ index: selected.index, error: e instanceof Error ? e.message : String(e) }); },
        );
        return () => { cancelled = true; };
    }, [io, selected]);
    const byIndex = useMemo(() => new Map(chunks.map((c) => [c.index, c] as const)), [chunks]);
    const current = tree && selected && tree.index === selected.index ? tree : null;
    return (
        <div className={`vw-shell--row ${styles.region}`}>
            <div className={`vw-scroll ${styles.chunks}`}>
                <div className={styles.grid} role="group" aria-label={t('preview.gameAsset.chunkGrid')}>
                    {Array.from({ length: 1024 }, (_, i) => {
                        const c = byIndex.get(i);
                        return (
                            <button
                                key={i}
                                type="button"
                                className={`${styles.cell} ${c ? styles.present : ''} ${selected?.index === i ? styles.chosen : ''}`}
                                disabled={!c}
                                aria-pressed={selected?.index === i}
                                aria-label={t('preview.gameAsset.chunkAt', { x: (rx ?? 0) * 32 + (i % 32), z: (rz ?? 0) * 32 + Math.floor(i / 32) })}
                                title={`${(rx ?? 0) * 32 + (i % 32)}, ${(rz ?? 0) * 32 + Math.floor(i / 32)}`}
                                onClick={() => c && setSelected(c)}
                            />
                        );
                    })}
                </div>
                <p className={styles.note}>{t('preview.gameAsset.chunkCount', { count: chunks.length })}</p>
            </div>
            <div className={`vw-scroll ${styles.tree}`}>
                {!selected && <p className={styles.note}>{t('preview.gameAsset.pickChunk')}</p>}
                {selected && !current && <p className={styles.note}>{t('preview.loadingPreview')}</p>}
                {current?.error && <p className={styles.note}>{current.error}</p>}
                {current?.node && <TreeView root={current.node} />}
            </div>
        </div>
    );
};

const VoxelPreview: React.FC<VoxelPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const ext = filename.toLowerCase().split('.').pop() ?? '';
    const load = useMemo(() => (io: Io) => loadVoxelFile(io, ext), [ext]);
    const file = useGameFile(fileUuid, shareToken, filename, load);
    const [tab, setTab] = useState<Tab>('blocks');
    const [capped, setCapped] = useState(false);
    if (file.error) return <StatusPane tone="error">{t('preview.gameAsset.error', { detail: file.error })}</StatusPane>;
    const loaded = file.value;
    if (file.loading || !loaded) return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    const note = loaded.kind === 'voxels'
        ? `${loaded.voxels.kind} / ${loaded.voxels.regions.map((r) => `${r.sx}x${r.sy}x${r.sz}`).join(', ')}`
        : loaded.kind === 'region' ? t('preview.gameAsset.chunkCount', { count: loaded.chunks.length }) : 'NBT';
    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{note}</span>
                {loaded.kind === 'voxels' && (
                    <div className="vw-bar-actions">
                        <ViewModeTabs
                            active={tab}
                            onChange={setTab}
                            items={[{ key: 'blocks', label: t('preview.gameAsset.tabBlocks') }, { key: 'tags', label: t('preview.gameAsset.tabTags') }]}
                        />
                    </div>
                )}
            </div>
            {loaded.kind === 'region' && file.io && <RegionView io={file.io} chunks={loaded.chunks} filename={filename} />}
            {loaded.kind === 'nbt' && <div className={`vw-scroll ${styles.tree}`}><TreeView root={loaded.tree} /></div>}
            {loaded.kind === 'voxels' && tab === 'tags' && <div className={`vw-scroll ${styles.tree}`}><TreeView root={loaded.tree} /></div>}
            {loaded.kind === 'voxels' && tab === 'blocks' && (
                <div className={`vw-shell--row ${styles.blocks}`}>
                    <VoxelScene voxels={loaded.voxels} onCapped={setCapped} />
                    <div className={`vw-scroll ${styles.counts}`}>
                        {capped && <p className={styles.note}>{t('preview.gameAsset.voxelCapped')}</p>}
                        <dl className="vw-kv">
                            {loaded.voxels.info.filter(([, v]) => v && v !== '0').map(([k, v], i) => <React.Fragment key={i}><dt className="vw-kv-key">{k}</dt><dd className={`vw-kv-value ${styles.value}`}>{v}</dd></React.Fragment>)}
                        </dl>
                        <h3 className="vw-section">{t('preview.gameAsset.blocks')}</h3>
                        <table className="vw-table vw-table--numeric">
                            <tbody>
                                {loaded.counts.slice(0, COUNT_ROWS).map(([name, n]) => <tr key={name}><td>{name}</td><td>{n}</td></tr>)}
                            </tbody>
                        </table>
                        {loaded.counts.length > COUNT_ROWS && <p className={styles.note}>{t('preview.gameAsset.moreRows', { shown: COUNT_ROWS, total: loaded.counts.length })}</p>}
                    </div>
                </div>
            )}
        </div>
    );
};

export default VoxelPreview;
