import React, { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { useTranslation } from 'react-i18next';
import { Box, Eye, EyeOff, Maximize2, PanelRight } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { fetchHead } from '../../../../lib/rangeBuffer';
import { STAGE, hexToInt } from '../Common/viewerPalette';
import { createThreeHost, type ThreeHost } from '../Common/threeHost';
import { NARROW_BREAKPOINT, useElementWidth, usePanelOpen } from '../Common/useElementWidth';
import { useContentUrl } from '../Common/ShareContext';
import ViewerPanel from '../Common/ViewerPanel';
import { DEFAULT_LINE, DEFAULT_SURFACE, GLASS_OPACITY } from './cad3d/palette';
import { MAX_FILE_BYTES, type Cad3dGroup, type Cad3dModel } from './cad3d/types';
import styles from './Cad3dPreview.module.css';

// Building models (IFC, by web-ifc) and Rhino models (3DM, by rhino3dm in a
// worker). Both reach this view as the same thing: meshes and polylines in
// groups (IFC spatial containers, 3DM layers) that the panel switches on and off.

interface Cad3dPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

type Loaded = { key: string; model: Cad3dModel } | { key: string; error: string };

const labelKey = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

const initialHidden = (model: Cad3dModel): Set<number> => new Set(model.groups.filter((g) => !g.visible).map((g) => g.id));

/** The groups in tree order with their depth. */
const flatten = (groups: Cad3dGroup[]): { group: Cad3dGroup; depth: number }[] => {
    const children = new Map<number | null, Cad3dGroup[]>();
    for (const g of groups) children.set(g.parent, [...(children.get(g.parent) ?? []), g]);
    const out: { group: Cad3dGroup; depth: number }[] = [];
    const visit = (parent: number | null, depth: number) => {
        for (const g of children.get(parent) ?? []) { out.push({ group: g, depth }); visit(g.id, depth + 1); }
    };
    visit(null, 0);
    return out;
};

const Cad3dPreview: React.FC<Cad3dPreviewProps> = ({ fileUuid, filename, shareToken, shareParentUuid }) => {
    const { t } = useTranslation();
    const contentUrl = useContentUrl(fileUuid, { shareToken, shareParentUuid });
    const rootRef = useRef<HTMLDivElement>(null);
    const hostRef = useRef<HTMLDivElement>(null);
    const threeRef = useRef<ThreeHost<THREE.PerspectiveCamera> | null>(null);
    const objectsRef = useRef<Map<number, THREE.Object3D[]>>(new Map());
    const modelObjectRef = useRef<THREE.Group | null>(null);
    const width = useElementWidth(rootRef);
    const narrow = width > 0 && width < NARROW_BREAKPOINT;
    const panel = usePanelOpen(narrow);
    const key = `${contentUrl}\u0000${filename}`;
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    const [glError, setGlError] = useState(false);
    const [toggled, setToggled] = useState<{ model: Cad3dModel; ids: Set<number> } | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        (async () => {
            try {
                const head = await fetchHead(contentUrl, MAX_FILE_BYTES, { signal });
                if (head.truncated) throw new Error(t('preview.geo3d.tooLarge', { limit: MAX_FILE_BYTES.toLocaleString() }));
                if (signal.aborted) return;
                const model = filename.toLowerCase().endsWith('.3dm')
                    ? await (await import('./cad3d/rhino3dm')).readRhino(head.bytes.slice().buffer)
                    : await (await import('./cad3d/ifc')).readIfc(head.bytes);
                if (!signal.aborted) setLoaded({ key, model });
            } catch (e) {
                if (!signal.aborted) setLoaded({ key, error: e instanceof Error ? e.message : String(e) });
            }
        })();
        return () => controller.abort();
    }, [contentUrl, filename, key, t]);

    const current = loaded && loaded.key === key ? loaded : null;
    const model = current && 'model' in current ? current.model : null;
    const hidden = useMemo(() => (model ? (toggled?.model === model ? toggled.ids : initialHidden(model)) : new Set<number>()), [model, toggled]);
    const tree = useMemo(() => (model ? flatten(model.groups) : []), [model]);

    const fit = () => {
        const three = threeRef.current;
        const object = modelObjectRef.current;
        if (!three || !object) return;
        const box = new THREE.Box3().setFromObject(object);
        if (box.isEmpty()) return;
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());
        const cam = three.camera;
        const dim = Math.max(size.x, size.y, size.z, 1e-6);
        const dist = (dim / (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2))) * 1.65;
        cam.near = Math.max(dim / 10000, 1e-4);
        cam.far = Math.max(dim * 10000, dist * 8);
        cam.up.set(0, 0, 1);
        cam.position.set(center.x + dist, center.y - dist * 1.15, center.z + dist * 0.75);
        cam.lookAt(center);
        cam.updateProjectionMatrix();
        three.controls!.target.copy(center);
        three.controls!.update();
        three.invalidate();
    };

    const frame = useEffectEvent(() => fit());

    useEffect(() => {
        const host = hostRef.current;
        if (!host) return;
        let three: ThreeHost<THREE.PerspectiveCamera>;
        try {
            three = createThreeHost(host, { camera: new THREE.PerspectiveCamera(45, Math.max(host.clientWidth, 1) / Math.max(host.clientHeight, 1), 0.1, 100000), renderOnDemand: true });
        } catch {
            queueMicrotask(() => setGlError(true));
            return;
        }
        three.scene.background = new THREE.Color(hexToInt(STAGE.ground));
        three.scene.add(new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 1.2));
        const key1 = new THREE.DirectionalLight(0xffffff, 1.7);
        key1.position.set(2, -3, 4);
        three.scene.add(key1);
        const fill = new THREE.DirectionalLight(0x93c5fd, 0.7);
        fill.position.set(-4, 2, 3);
        three.scene.add(fill);
        three.controls!.enableDamping = true;
        three.camera.up.set(0, 0, 1);
        threeRef.current = three;
        return () => {
            three.dispose();
            threeRef.current = null;
            modelObjectRef.current = null;
            objectsRef.current = new Map();
        };
    }, []);

    // The model's objects, built once per model.
    useEffect(() => {
        const three = threeRef.current;
        if (!three || !model) return;
        const root = new THREE.Group();
        const byGroup = new Map<number, THREE.Object3D[]>();
        const attach = (group: number, object: THREE.Object3D) => {
            root.add(object);
            byGroup.set(group, [...(byGroup.get(group) ?? []), object]);
        };
        for (const m of model.meshes) {
            const geometry = new THREE.BufferGeometry();
            geometry.setAttribute('position', new THREE.BufferAttribute(m.position, 3));
            geometry.setIndex(new THREE.BufferAttribute(m.index, 1));
            if (m.normal) geometry.setAttribute('normal', new THREE.BufferAttribute(m.normal, 3));
            else geometry.computeVertexNormals();
            if (m.colors) geometry.setAttribute('color', new THREE.BufferAttribute(m.colors, 3));
            const material = new THREE.MeshStandardMaterial({
                color: m.colors ? 0xffffff : m.color ?? DEFAULT_SURFACE,
                vertexColors: m.colors !== null,
                side: THREE.DoubleSide,
                metalness: 0.1,
                roughness: 0.6,
                transparent: m.translucent,
                opacity: m.translucent ? GLASS_OPACITY : 1,
                depthWrite: !m.translucent,
            });
            const mesh = new THREE.Mesh(geometry, material);
            mesh.name = m.name;
            attach(m.group, mesh);
        }
        for (const l of model.lines) {
            const geometry = new THREE.BufferGeometry();
            geometry.setAttribute('position', new THREE.BufferAttribute(l.positions, 3));
            const line = new THREE.Line(geometry, new THREE.LineBasicMaterial({ color: l.color ?? DEFAULT_LINE }));
            line.name = l.name;
            attach(l.group, line);
        }
        three.scene.add(root);
        modelObjectRef.current = root;
        objectsRef.current = byGroup;
        frame();
        return () => {
            three.scene.remove(root);
            root.traverse((o) => {
                const r = o as THREE.Mesh;
                r.geometry?.dispose();
                const mat = r.material;
                if (Array.isArray(mat)) mat.forEach((x) => x.dispose()); else mat?.dispose();
            });
            if (modelObjectRef.current === root) modelObjectRef.current = null;
        };
    }, [model]);

    // Visibility: a group is shown when neither it nor a group above it is hidden.
    useEffect(() => {
        const three = threeRef.current;
        if (!three || !model) return;
        const parentOf = new Map(model.groups.map((g) => [g.id, g.parent]));
        const shown = (id: number): boolean => {
            for (let g: number | null = id, n = 0; g !== null && n < 10000; g = parentOf.get(g) ?? null, n++) if (hidden.has(g)) return false;
            return true;
        };
        for (const [group, objects] of objectsRef.current) for (const o of objects) o.visible = shown(group);
        three.invalidate();
    }, [hidden, model]);

    const toggle = (id: number) => {
        if (!model) return;
        const next = new Set(hidden);
        if (next.has(id)) next.delete(id); else next.add(id);
        setToggled({ model, ids: next });
    };

    const empty = model !== null && model.meshes.length === 0 && model.lines.length === 0;

    return (
        <div ref={rootRef} className={`vw-shell ${styles.shell}`}>
            <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                <Box size={15} />
                <span className="vw-bar-title">{filename}</span>
                {model && !narrow && <span className="vw-bar-note ui-text-ellipsis">{model.format}</span>}
                <div className="vw-bar-actions">
                    {model && !empty && (
                        <button type="button" className="ui-tab-btn" onClick={fit} title={t('preview.fitToScreen')} aria-label={t('preview.fitToScreen')}><Maximize2 size={13} /></button>
                    )}
                    {model && (
                        <button type="button" onClick={panel.toggle} aria-expanded={panel.open} title={t('preview.geo3d.togglePanel')} aria-label={t('preview.geo3d.togglePanel')} className={`ui-tab-btn${panel.open ? ' is-active' : ''}`}>
                            <PanelRight size={13} />
                        </button>
                    )}
                </div>
            </div>
            <div className={styles.body}>
                <div className="vw-stage vw-stage--grab">
                    <div ref={hostRef} className={styles.host} />
                    {!current && <StatusPane tone="loading" overlay onMedia>{t('preview.geo3d.loading')}</StatusPane>}
                    {current && 'error' in current && <StatusPane tone="error" overlay onMedia icon={<Box size={36} />}>{t('preview.geo3d.failed', { message: current.error })}</StatusPane>}
                    {glError && <StatusPane overlay onMedia stacked padded icon={<Box size={28} />}>{t('preview.geo3d.webglUnavailable')}</StatusPane>}
                    {empty && <StatusPane overlay onMedia stacked padded icon={<Box size={28} />}>{t('preview.geo3d.nothingToDraw')}</StatusPane>}
                    {model && !empty && <div className="vw-plate vw-plate--bottom-right vw-hint">{t('preview.geo3d.orbitHint')}</div>}
                </div>
                {panel.open && model && (
                    <ViewerPanel drawer={narrow} onClose={panel.close} className="vw-scroll">
                        {model.notes.map((n) => <p key={n} className="vw-note">{t(`preview.geo3d.note.${n}`)}</p>)}
                        <div className="vw-section">{t(model.format === 'IFC' ? 'preview.geo3d.spatialTree' : 'preview.geo3d.layers')}<span className={styles.spacer} /><span>{model.groups.length}</span></div>
                        {tree.map(({ group, depth }) => {
                            const on = !hidden.has(group.id);
                            return (
                                <div key={group.id} className={`vw-row${on ? '' : ' is-off'}`} style={{ paddingInlineStart: `calc(var(--space-2) + ${depth} * var(--space-3))` }}>
                                    <button type="button" className={styles.eye} aria-pressed={on} onClick={() => toggle(group.id)} aria-label={t('preview.geo3d.showGroup', { name: group.name || group.kind })} title={t('preview.geo3d.showGroup', { name: group.name || group.kind })}>
                                        {on ? <Eye size={14} /> : <EyeOff size={14} />}
                                    </button>
                                    <span className="vw-row-name" title={`${group.kind} ${group.name}`}>{group.name || group.kind}</span>
                                    {model.format === 'IFC' && <span className="vw-note">{group.kind}</span>}
                                    <span className="vw-row-count">{group.count.toLocaleString()}</span>
                                </div>
                            );
                        })}
                        <div className="vw-section">{t('preview.geo3d.info')}</div>
                        <div className="vw-kv">
                            {model.info.map(([k, v]) => (
                                <React.Fragment key={k}>
                                    <span className="vw-kv-key">{t(`preview.geo3d.label.${labelKey(k)}`, { defaultValue: k })}</span>
                                    <span className="vw-kv-value">{v}</span>
                                </React.Fragment>
                            ))}
                        </div>
                    </ViewerPanel>
                )}
            </div>
        </div>
    );
};

export default Cad3dPreview;
