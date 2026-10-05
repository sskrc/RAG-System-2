import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Atom as AtomIcon, Box, ChevronLeft, ChevronRight, Maximize2, PanelRight, RotateCcw, X } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { NARROW_BREAKPOINT, useElementWidth, usePanelOpen } from '../Common/useElementWidth';
import { STAGE, hexToInt } from '../Common/viewerPalette';
import StatusPane from '../../../common/StatusPane';
import { fetchHead } from '../../../../lib/rangeBuffer';
import { entryMolecule, LIMITS, MoleculeError, type Bond, type Molecule, type MoleculeFile, type MoleculeFormat } from './molecule/model';
import { parseMoleculeBytes } from './molecule/parse';
import { resolveBonds } from './molecule/bonds';
import { hillFormula, summarize } from './molecule/summary';
import { residueClass, type ResidueClass } from './molecule/elements';
import {
    CHARGE_CSS, LIGHTS, RAMP_CSS, RESIDUE_COLORS, SELECTION, chainColor, elementColor,
} from './molecule/palette';
import {
    LARGE_STRUCTURE, atomColors, boundsOf, buildCell, buildMolecule, displayRadius, pickAtom, visibleMask,
    type BuiltMolecule, type ColorScheme, type DrawStyle,
} from './molecule/scene';

// Molecular structure viewer: PDB / PQR / mmCIF / CIF / MOL / SDF / MOL2 / GRO.
// three.js with OrbitControls, so the mouse mapping matches the other 3D
// previews: left drag = rotate, right drag = pan, wheel = zoom.

interface MoleculePreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
    compact?: boolean;
}

const FORMAT_LABEL: Record<MoleculeFormat, string> = {
    pdb: 'PDB', pqr: 'PQR', mmcif: 'mmCIF', cif: 'CIF', mol: 'MOL', sdf: 'SDF', mol2: 'MOL2', gro: 'GRO',
};

const STYLES: DrawStyle[] = ['ballstick', 'spacefill', 'sticks', 'lines'];
const RESIDUE_ORDER: ResidueClass[] = ['hydrophobic', 'polar', 'acidic', 'basic', 'special', 'nucleic', 'water', 'other'];
/** Rows a list in the panel renders before it says "and N more". */
const LIST_CAP = 300;
/** Above this many entries the selector is a number field instead of a dropdown. */
const SELECT_CAP = 500;

interface LoadError { code: string; detail?: string }

interface Current {
    mol: Molecule | null;
    bonds: Bond[];
    perceived: boolean;
    capped: boolean;
    error: LoadError | null;
}

interface ThreeState {
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    controls: OrbitControls;
    content: BuiltMolecule | null;
    cell: { object: THREE.LineSegments; dispose(): void } | null;
    highlight: THREE.Mesh;
    dirty: boolean;
    frame: number;
}

const toError = (e: unknown): LoadError =>
    e instanceof MoleculeError ? { code: e.code, detail: e.message } : { code: 'badFormat', detail: e instanceof Error ? e.message : String(e) };

const fmt = (v: number, d = 3) => (Number.isInteger(v) ? String(v) : v.toFixed(d));

const MoleculePreview: React.FC<MoleculePreviewProps> = ({ fileUuid, filename, shareToken, compact = false }) => {
    const { t } = useTranslation();
    const [file, setFile] = useState<MoleculeFile | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<LoadError | null>(null);
    const [entryIdx, setEntryIdx] = useState(0);
    const [style, setStyle] = useState<DrawStyle | null>(null);
    const [scheme, setScheme] = useState<ColorScheme>('element');
    const [hideWater, setHideWater] = useState(false);
    const [hideH, setHideH] = useState(false);
    const [showCell, setShowCell] = useState(true);
    const [hiddenChains, setHiddenChains] = useState<ReadonlySet<string>>(new Set());
    const [picked, setPicked] = useState(-1);
    const [glError, setGlError] = useState(false);

    const rootRef = useRef<HTMLDivElement>(null);
    const hostRef = useRef<HTMLDivElement>(null);
    const threeRef = useRef<ThreeState | null>(null);
    const fitPendingRef = useRef(true);
    const pickRef = useRef<{ mol: Molecule; built: BuiltMolecule } | null>(null);
    const width = useElementWidth(rootRef);
    const narrow = width > 0 && width < NARROW_BREAKPOINT;
    const panel = usePanelOpen(narrow, compact);

    // A new file on the same instance goes back to the loading pane rather
    // than showing the previous structure until the fetch lands.
    const loadKey = `${fileUuid}\u0000${shareToken ?? ''}`;
    const [loadedKey, setLoadedKey] = useState(loadKey);
    if (loadedKey !== loadKey) {
        setLoadedKey(loadKey);
        setFile(null);
        setError(null);
        setLoading(true);
    }

    // ───────────── load ─────────────
    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                // Only LIMITS.maxBytes of the file is read (PA-211).
                const head = await fetchHead(buildContentUrl(fileUuid, shareToken), LIMITS.maxBytes);
                if (cancelled) return;
                const parsed = parseMoleculeBytes(head.buffer, filename, head.truncated);
                if (cancelled) return;
                fitPendingRef.current = true;
                setFile(parsed);
                setEntryIdx(0);
                setStyle(null);
                setScheme('element');
                setHiddenChains(new Set());
                setPicked(-1);
                setError(null);
                setLoading(false);
            } catch (e) {
                if (cancelled) return;
                setFile(null);
                setError(toError(e));
                setLoading(false);
            }
        })();
        return () => { cancelled = true; };
    }, [fileUuid, shareToken, filename]);

    // ───────────── derived structure ─────────────
    const current = useMemo<Current | null>(() => {
        if (!file) return null;
        const entry = file.entries[Math.min(entryIdx, file.entries.length - 1)];
        try {
            const mol = entryMolecule(entry);
            if (mol.atoms.length === 0) throw new MoleculeError('noAtoms');
            const b = resolveBonds(mol);
            return { mol, bonds: b.bonds, perceived: b.perceived, capped: b.capped, error: null };
        } catch (e) {
            return { mol: null, bonds: [], perceived: false, capped: false, error: toError(e) };
        }
    }, [file, entryIdx]);
    const mol = current?.mol ?? null;

    const summary = useMemo(() => (mol ? summarize(mol.atoms) : null), [mol]);
    const formula = useMemo(() => (mol ? hillFormula(mol.atoms) : []), [mol]);
    const chainIndex = useMemo(() => new Map((summary?.chains ?? []).map((c, i) => [c.id, i])), [summary]);

    const schemes = useMemo<ColorScheme[]>(() => {
        const s: ColorScheme[] = ['element'];
        if (!summary) return s;
        if (summary.chains.length > 1) s.push('chain');
        if (summary.polymer) s.push('residue');
        if (summary.bRange) s.push('bfactor');
        if (summary.chargeRange) s.push('charge');
        return s;
    }, [summary]);
    const effScheme: ColorScheme = schemes.includes(scheme) ? scheme : 'element';
    const autoLines = !!mol && mol.atoms.length > LARGE_STRUCTURE;
    const effStyle: DrawStyle = style ?? (autoLines ? 'lines' : 'ballstick');

    const colors = useMemo(() => (mol && summary
        ? atomColors(mol.atoms, effScheme, { chainIndex, bRange: summary.bRange, chargeRange: summary.chargeRange })
        : null), [mol, summary, effScheme, chainIndex]);
    const mask = useMemo(() => (mol ? visibleMask(mol.atoms, { hideWater, hideHydrogens: hideH, hiddenChains }) : null),
        [mol, hideWater, hideH, hiddenChains]);

    // ───────────── three.js scene (lifetime = component) ─────────────
    useEffect(() => {
        const host = hostRef.current;
        if (!host) return;
        let renderer: THREE.WebGLRenderer;
        try {
            renderer = new THREE.WebGLRenderer({ antialias: true });
        } catch {
            setGlError(true);
            return;
        }
        const w0 = Math.max(host.clientWidth, 1), h0 = Math.max(host.clientHeight, 1);
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        renderer.setSize(w0, h0);
        // The same fixed ground `.vw-stage` paints: a model is judged against a constant.
        renderer.setClearColor(hexToInt(STAGE.ground), 1);
        host.appendChild(renderer.domElement);
        renderer.domElement.style.display = 'block';
        renderer.domElement.style.touchAction = 'none';

        const scene = new THREE.Scene();
        const camera = new THREE.PerspectiveCamera(40, w0 / h0, 0.1, 5000);
        camera.position.set(0, 0, 50);
        scene.add(camera);
        scene.add(new THREE.HemisphereLight(LIGHTS.sky, LIGHTS.ground, 1.1));
        // A headlight riding with the camera, so the side facing the viewer is always lit.
        const key = new THREE.DirectionalLight(LIGHTS.key, 1.9);
        key.position.set(0.4, 0.6, 1);
        camera.add(key);
        camera.add(key.target);
        key.target.position.set(0, 0, -1);

        const highlight = new THREE.Mesh(
            new THREE.SphereGeometry(1, 24, 16),
            new THREE.MeshBasicMaterial({ color: hexToInt(SELECTION), transparent: true, opacity: 0.45, depthWrite: false }),
        );
        highlight.visible = false;
        highlight.renderOrder = 2;
        scene.add(highlight);

        const controls = new OrbitControls(camera, renderer.domElement);
        controls.enableDamping = true;
        controls.dampingFactor = 0.1;
        controls.rotateSpeed = 0.9;
        controls.zoomSpeed = 1.2;
        controls.panSpeed = 0.9;
        controls.screenSpacePanning = true;

        const state: ThreeState = { renderer, scene, camera, controls, content: null, cell: null, highlight, dirty: true, frame: 0 };
        threeRef.current = state;

        // Render only when something moved: a 100k-atom scene at 60 fps while
        // the user reads the side panel is wasted battery.
        const animate = () => {
            state.frame = requestAnimationFrame(animate);
            const moved = controls.update();
            if (moved || state.dirty) {
                state.dirty = false;
                renderer.render(scene, camera);
            }
        };
        animate();

        const ro = new ResizeObserver(() => {
            const w = Math.max(host.clientWidth, 1), h = Math.max(host.clientHeight, 1);
            renderer.setSize(w, h);
            camera.aspect = w / h;
            camera.updateProjectionMatrix();
            state.dirty = true;
        });
        ro.observe(host);

        // A click (not a drag) picks the atom under the pointer.
        let down: { x: number; y: number; t: number } | null = null;
        const onDown = (e: PointerEvent) => { down = e.button === 0 ? { x: e.clientX, y: e.clientY, t: performance.now() } : null; };
        const onUp = (e: PointerEvent) => {
            const d = down;
            down = null;
            if (!d || e.button !== 0) return;
            if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5 || performance.now() - d.t > 600) return;
            const p = pickRef.current;
            if (!p) return;
            const rect = renderer.domElement.getBoundingClientRect();
            const idx = pickAtom(p.mol.atoms, p.built, camera, e.clientX - rect.left, e.clientY - rect.top, rect.width, rect.height);
            setPicked(idx);
        };
        renderer.domElement.addEventListener('pointerdown', onDown);
        renderer.domElement.addEventListener('pointerup', onUp);

        return () => {
            ro.disconnect();
            cancelAnimationFrame(state.frame);
            renderer.domElement.removeEventListener('pointerdown', onDown);
            renderer.domElement.removeEventListener('pointerup', onUp);
            controls.dispose();
            if (state.content) { scene.remove(state.content.group); state.content.dispose(); }
            if (state.cell) { scene.remove(state.cell.object); state.cell.dispose(); }
            highlight.geometry.dispose();
            (highlight.material as THREE.Material).dispose();
            renderer.dispose();
            if (renderer.domElement.parentNode === host) host.removeChild(renderer.domElement);
            threeRef.current = null;
            pickRef.current = null;
        };
    }, []);

    const fitView = (s: ThreeState, m: Molecule, keepDirection: boolean) => {
        const { center, radius } = boundsOf(m.atoms, m.cell);
        const cam = s.camera;
        // Fit the narrower of the two field-of-view angles: a phone's stage is portrait.
        const halfV = (cam.fov * Math.PI) / 360;
        const halfH = Math.atan(Math.tan(halfV) * cam.aspect);
        const dist = radius / Math.sin(Math.min(halfV, halfH)) * 1.05;
        // A crystal is read along no particular axis: tilt so all three cell edges show.
        const home = m.cell ? new THREE.Vector3(0.45, 0.35, 1) : new THREE.Vector3(0, 0, 1);
        const dir = keepDirection ? cam.position.clone().sub(s.controls.target) : home;
        if (dir.lengthSq() < 1e-9) dir.set(0, 0, 1);
        dir.normalize();
        s.controls.target.copy(center);
        cam.position.copy(center).addScaledVector(dir, dist);
        if (!keepDirection) cam.up.set(0, 1, 0);
        cam.near = Math.max(dist / 200, 0.01);
        cam.far = dist * 6 + radius * 4;
        cam.updateProjectionMatrix();
        cam.lookAt(center);
        s.controls.update();
        s.dirty = true;
    };

    // ───────────── (re)build the model ─────────────
    useEffect(() => {
        const s = threeRef.current;
        if (!s) return;
        if (s.content) { s.scene.remove(s.content.group); s.content.dispose(); s.content = null; }
        if (s.cell) { s.scene.remove(s.cell.object); s.cell.dispose(); s.cell = null; }
        pickRef.current = null;
        if (mol && colors && mask && current) {
            const built = buildMolecule(mol.atoms, current.bonds, colors, mask, effStyle);
            s.scene.add(built.group);
            s.content = built;
            pickRef.current = { mol, built };
            if (mol.cell && showCell) {
                s.cell = buildCell(mol.cell);
                s.scene.add(s.cell.object);
            }
            if (fitPendingRef.current) {
                fitPendingRef.current = false;
                fitView(s, mol, false);
            }
        }
        s.dirty = true;
    }, [mol, current, colors, mask, effStyle, showCell]);

    // The picked atom's halo.
    useEffect(() => {
        const s = threeRef.current;
        if (!s) return;
        const a = mol && picked >= 0 ? mol.atoms[picked] : null;
        s.highlight.visible = !!a;
        if (a) {
            const r = displayRadius(a.el, effStyle) * 1.25 + 0.15;
            s.highlight.position.set(a.x, a.y, a.z);
            s.highlight.scale.setScalar(r);
        }
        s.dirty = true;
    }, [picked, mol, effStyle]);

    const fitCurrent = () => {
        const s = threeRef.current;
        if (s && mol) fitView(s, mol, false);
    };

    const selectEntry = (i: number) => {
        if (!file) return;
        const n = Math.max(0, Math.min(file.entries.length - 1, i));
        setEntryIdx(n);
        setPicked(-1);
        setHiddenChains(new Set());
    };

    const toggleChain = (id: string) => {
        setHiddenChains(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id); else next.add(id);
            return next;
        });
    };

    // ───────────── render ─────────────
    const errorText = (e: LoadError) => {
        switch (e.code) {
            case 'notPdb': return t('preview.molecule.notPdb');
            case 'binary': return t('preview.molecule.binary');
            case 'noAtoms': return t('preview.molecule.noAtoms');
            default: return t('preview.molecule.badFormat', { detail: e.detail ?? '' });
        }
    };
    const shownError = error ?? current?.error ?? null;

    const styleItems = STYLES.map(k => ({ key: k, label: t(`preview.molecule.style_${k}`) }));
    const entry = file ? file.entries[Math.min(entryIdx, file.entries.length - 1)] : null;
    const entryLabel = (i: number) => {
        const e = file!.entries[i];
        return e.variant === 'cell' ? `${e.label} — ${t('preview.molecule.packedCell')}` : e.label;
    };
    const kindLabel = file ? t(`preview.molecule.kind_${file.entryKind}`) : '';
    const pickedAtom = mol && picked >= 0 ? mol.atoms[picked] : null;
    const formulaNode = formula.map(([el, n]) => (
        <React.Fragment key={el}>{el}{n > 1 && <sub>{n}</sub>}</React.Fragment>
    ));
    const residueCounts = useMemo(() => {
        const m = new Map<ResidueClass, number>();
        if (!mol || effScheme !== 'residue') return m;
        let last = '';
        for (const a of mol.atoms) {
            const k = `${a.chain}|${a.resSeq}|${a.iCode}|${a.resName}`;
            if (k === last) continue;
            last = k;
            const c = residueClass(a.resName);
            m.set(c, (m.get(c) ?? 0) + 1);
        }
        return m;
    }, [mol, effScheme]);

    const metaLabel = (k: string) => {
        switch (k) {
            case 'id': return t('preview.molecule.meta_id');
            case 'classification': return t('preview.molecule.meta_classification');
            case 'compound': return t('preview.molecule.meta_compound');
            case 'method': return t('preview.molecule.meta_method');
            case 'resolution': return t('preview.molecule.meta_resolution');
            case 'date': return t('preview.molecule.meta_date');
            case 'formulaSum': return t('preview.molecule.meta_formulaSum');
            case 'spaceGroup': return t('preview.molecule.meta_spaceGroup');
            case 'cell': return t('preview.molecule.meta_cell');
            case 'angles': return t('preview.molecule.meta_angles');
            default: return k;
        }
    };

    return (
        <div ref={rootRef} className="vw-shell" style={{ minHeight: compact ? '250px' : '400px' }}>
            {!compact && (
                <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                    <AtomIcon size={15} />
                    <span className="vw-bar-title">{filename}</span>
                    {file && mol && !narrow && (
                        <span className="vw-bar-note ui-text-ellipsis">
                            {FORMAT_LABEL[file.format]} · {formulaNode}
                        </span>
                    )}
                    {mol && (
                        <div className="vw-bar-tabs">
                            <ViewModeTabs active={effStyle} items={styleItems} onChange={setStyle} stretch={narrow} />
                        </div>
                    )}
                    {file && (
                    <div className="vw-bar-actions">
                        <button onClick={fitCurrent} title={t('preview.fitToScreen')} className="ui-tab-btn">
                            <Maximize2 size={13} />{!narrow && <> {t('preview.fitToScreen')}</>}
                        </button>
                        <button onClick={panel.toggle} title={t('preview.molecule.togglePanel')} className={`ui-tab-btn${panel.open ? ' is-active' : ''}`}>
                            <PanelRight size={13} />
                        </button>
                    </div>
                    )}
                </div>
            )}

            <div style={{ flex: 1, display: 'flex', minHeight: 0, position: 'relative' }}>
                {/* Atoms are painted in their element colours on a fixed ground,
                    so this is a media stage in every theme. */}
                <div className="vw-stage">
                    <div ref={hostRef} style={{ width: '100%', height: '100%', cursor: 'grab', overflow: 'hidden' }} />

                    {loading && <StatusPane tone="loading" overlay onMedia>{t('preview.molecule.parsing')}</StatusPane>}
                    {!loading && shownError && <StatusPane tone="error" overlay onMedia>{errorText(shownError)}</StatusPane>}
                    {glError && (
                        <StatusPane overlay onMedia stacked padded icon={<Box size={28} />}>{t('preview.molecule.webglUnavailable')}</StatusPane>
                    )}

                    {pickedAtom && (
                        <div className="vw-plate vw-plate--block vw-plate--top-left">
                            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                                {/* The atom's own element colour. */}
                                <span className="vw-swatch" style={{ background: elementColor(pickedAtom.el) }} />
                                <strong>{pickedAtom.el}</strong>
                                <span>{pickedAtom.name}</span>
                                <span style={{ flex: 1 }} />
                                <button className="vw-media-btn" onClick={() => setPicked(-1)} title={t('preview.molecule.clearPick')}>
                                    <X size={12} />
                                </button>
                            </div>
                            {pickedAtom.resName && (
                                <div>
                                    <span className="vw-plate-dim">{t('preview.molecule.pickResidue')} </span>
                                    {pickedAtom.resName} {pickedAtom.resSeq}{pickedAtom.iCode}
                                    {pickedAtom.chain && <><span className="vw-plate-dim"> · {t('preview.molecule.pickChain')} </span>{pickedAtom.chain}</>}
                                </div>
                            )}
                            <div>
                                <span className="vw-plate-dim">xyz </span>
                                {pickedAtom.x.toFixed(3)}, {pickedAtom.y.toFixed(3)}, {pickedAtom.z.toFixed(3)} Å
                            </div>
                            <div className="vw-plate-dim">
                                {t('preview.molecule.pickSerial')} {pickedAtom.serial}
                                {summary?.bRange && <> · {t('preview.molecule.pickB')} {pickedAtom.b.toFixed(2)}</>}
                                {pickedAtom.charge !== 0 && <> · {t('preview.molecule.pickCharge')} {fmt(pickedAtom.charge, 4)}</>}
                            </div>
                        </div>
                    )}

                    {mol && !compact && !narrow && (
                        <div className="vw-plate vw-plate--bottom-left vw-plate-dim" style={{ pointerEvents: 'none' }}>
                            <span>{t('preview.molecule.atomsCount', { count: mol.atoms.length })}</span>
                            <span>{t('preview.molecule.bondsCount', { count: current?.bonds.length ?? 0 })}</span>
                            {file?.truncated && <span className="vw-plate-warning">{t('preview.molecule.truncated')}</span>}
                        </div>
                    )}
                    {mol && !narrow && !compact && (
                        <div className="vw-plate vw-plate--bottom-right vw-hint">{t('preview.molecule.orbitHint')}</div>
                    )}
                    {compact && mol && (
                        <div className="vw-plate vw-plate--top-right" style={{ padding: 'var(--space-2)' }}>
                            <button onClick={fitCurrent} title={t('preview.fitToScreen')} className="vw-media-btn">
                                <RotateCcw size={13} />
                            </button>
                        </div>
                    )}
                </div>

                {panel.open && file && (
                    <>
                    {narrow && <div className="vw-scrim" onClick={panel.close} />}
                    <aside className={narrow ? 'vw-panel vw-panel--drawer vw-scroll' : 'vw-panel vw-scroll'}>
                        {file.entries.length > 1 && (
                            <>
                                <div className="vw-section">{kindLabel}<span style={{ flex: 1 }} /><span>{entryIdx + 1} / {file.entries.length}</span></div>
                                <div style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center', padding: '0 var(--space-2)' }}>
                                    <button className="ui-tab-btn" onClick={() => selectEntry(entryIdx - 1)} disabled={entryIdx === 0} title={t('preview.molecule.prev')}>
                                        <ChevronLeft size={13} />
                                    </button>
                                    {file.entries.length <= SELECT_CAP ? (
                                        <select value={entryIdx} onChange={e => selectEntry(+e.target.value)} className="vw-field" style={{ flex: 1, minWidth: 0, textAlign: 'left' }}>
                                            {file.entries.map((_, i) => <option key={i} value={i}>{i + 1}. {entryLabel(i)}</option>)}
                                        </select>
                                    ) : (
                                        <input
                                            type="number" min={1} max={file.entries.length} value={entryIdx + 1}
                                            onChange={e => selectEntry((Number.parseInt(e.target.value, 10) || 1) - 1)}
                                            className="vw-field" style={{ flex: 1, minWidth: 0 }}
                                        />
                                    )}
                                    <button className="ui-tab-btn" onClick={() => selectEntry(entryIdx + 1)} disabled={entryIdx >= file.entries.length - 1} title={t('preview.molecule.next')}>
                                        <ChevronRight size={13} />
                                    </button>
                                </div>
                                {entry && file.entries.length > SELECT_CAP && <div className="vw-note">{entryLabel(entryIdx)}</div>}
                            </>
                        )}

                        <div className="vw-section">{t('preview.molecule.info')}</div>
                        <div className="vw-kv" style={{ padding: '0 var(--space-2)' }}>
                            {(mol?.title || file.title) && (
                                <><span className="vw-kv-key">{t('preview.molecule.fTitle')}</span><span className="vw-kv-value">{mol?.title || file.title}</span></>
                            )}
                            <span className="vw-kv-key">{t('preview.molecule.fFormat')}</span><span className="vw-kv-value">{FORMAT_LABEL[file.format]}</span>
                            {mol && summary && (
                                <>
                                    <span className="vw-kv-key">{t('preview.molecule.fFormula')}</span><span className="vw-kv-value">{formulaNode}</span>
                                    <span className="vw-kv-key">{t('preview.molecule.fAtoms')}</span><span className="vw-kv-value">{summary.atoms.toLocaleString()}</span>
                                    <span className="vw-kv-key">{t('preview.molecule.fBonds')}</span>
                                    <span className="vw-kv-value">
                                        {current!.bonds.length.toLocaleString()}
                                        {current!.perceived && <span style={{ color: 'var(--text-muted)' }}> ({t('preview.molecule.bondsPerceived')})</span>}
                                    </span>
                                    {summary.residues > 0 && (
                                        <><span className="vw-kv-key">{t('preview.molecule.fResidues')}</span><span className="vw-kv-value">{summary.residues.toLocaleString()}</span></>
                                    )}
                                    {summary.chains.length > 1 && (
                                        <><span className="vw-kv-key">{t('preview.molecule.fChains')}</span><span className="vw-kv-value">{summary.chains.length}</span></>
                                    )}
                                </>
                            )}
                            {file.meta.map(([k, v]) => (
                                <React.Fragment key={k}><span className="vw-kv-key">{metaLabel(k)}</span><span className="vw-kv-value">{v}</span></React.Fragment>
                            ))}
                        </div>
                        {current?.capped && <div className="vw-note">{t('preview.molecule.bondsCapped')}</div>}
                        {file.truncated && <div className="vw-note">{t('preview.molecule.truncated')}</div>}
                        {autoLines && style === null && <div className="vw-note">{t('preview.molecule.largeNote')}</div>}

                        {mol && summary && (
                            <>
                                <div className="vw-section">{t('preview.molecule.color')}</div>
                                {schemes.map(k => (
                                    <button key={k} className={`vw-row${effScheme === k ? ' is-active' : ''}`} onClick={() => setScheme(k)}>
                                        <span className="vw-row-name">{t(`preview.molecule.scheme_${k}`)}</span>
                                    </button>
                                ))}
                                {effScheme === 'element' && (
                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2) var(--space-4)', padding: 'var(--space-3) var(--space-3) 0' }}>
                                        {formula.map(([el, n]) => (
                                            <span key={el} style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                                                {/* CPK colour of the element, as the model is painted. */}
                                                <span className="vw-swatch" style={{ background: elementColor(el) }} />
                                                {el}<span style={{ color: 'var(--text-muted)' }}>{n}</span>
                                            </span>
                                        ))}
                                    </div>
                                )}
                                {effScheme === 'residue' && RESIDUE_ORDER.filter(c => residueCounts.has(c)).map(c => (
                                    <div key={c} className="vw-row" style={{ cursor: 'default' }}>
                                        <span className="vw-swatch" style={{ background: RESIDUE_COLORS[c] }} />
                                        <span className="vw-row-name">{t(`preview.molecule.res_${c}`)}</span>
                                        <span className="vw-row-count">{residueCounts.get(c)}</span>
                                    </div>
                                ))}
                                {(effScheme === 'bfactor' || effScheme === 'charge') && (() => {
                                    const range = effScheme === 'bfactor' ? summary.bRange! : summary.chargeRange!;
                                    const m = Math.max(Math.abs(range[0]), Math.abs(range[1]));
                                    const [lo, hi] = effScheme === 'bfactor' ? range : [-m, m];
                                    return (
                                        <div style={{ padding: 'var(--space-3) var(--space-3) 0' }}>
                                            <div style={{ height: '10px', borderRadius: 'var(--radius-1)', border: '1px solid var(--border-strong)', background: effScheme === 'bfactor' ? RAMP_CSS : CHARGE_CSS }} />
                                            <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-muted)', fontSize: 'var(--text-1)', marginTop: 'var(--space-1)' }}>
                                                <span>{fmt(lo, 2)}</span><span>{fmt(hi, 2)}</span>
                                            </div>
                                        </div>
                                    );
                                })()}

                                {(summary.waters > 0 || summary.hydrogens > 0 || mol.cell) && (
                                    <div className="vw-section">{t('preview.molecule.display')}</div>
                                )}
                                {summary.waters > 0 && (
                                    <label className="vw-row">
                                        <input type="checkbox" checked={hideWater} onChange={e => setHideWater(e.target.checked)} style={{ accentColor: 'var(--accent-primary)' }} />
                                        <span className="vw-row-name">{t('preview.molecule.hideWater')}</span>
                                        <span className="vw-row-count">{summary.waters}</span>
                                    </label>
                                )}
                                {summary.hydrogens > 0 && (
                                    <label className="vw-row">
                                        <input type="checkbox" checked={hideH} onChange={e => setHideH(e.target.checked)} style={{ accentColor: 'var(--accent-primary)' }} />
                                        <span className="vw-row-name">{t('preview.molecule.hideHydrogens')}</span>
                                        <span className="vw-row-count">{summary.hydrogens}</span>
                                    </label>
                                )}
                                {mol.cell && (
                                    <label className="vw-row">
                                        <input type="checkbox" checked={showCell} onChange={e => setShowCell(e.target.checked)} style={{ accentColor: 'var(--accent-primary)' }} />
                                        <span className="vw-row-name">{t(file.format === 'gro' ? 'preview.molecule.showBox' : 'preview.molecule.showCell')}</span>
                                    </label>
                                )}

                                {summary.chains.length > 1 && (
                                    <>
                                        <div className="vw-section">{t('preview.molecule.chains')}<span style={{ flex: 1 }} /><span>{summary.chains.length}</span></div>
                                        {summary.chains.slice(0, LIST_CAP).map((c, i) => (
                                            <button key={c.id || '\u0000'} className={`vw-row${hiddenChains.has(c.id) ? ' is-off' : ''}`} onClick={() => toggleChain(c.id)}>
                                                {/* The chain's colour in the chain scheme. */}
                                                <span className="vw-swatch" style={{ background: chainColor(i) }} />
                                                <span className="vw-row-name">{c.id || t('preview.molecule.noChain')}{c.hetOnly && <span style={{ color: 'var(--text-muted)' }}> · {t('preview.molecule.hetOnly')}</span>}</span>
                                                <span className="vw-row-count">{c.residues || c.atoms}</span>
                                            </button>
                                        ))}
                                        {summary.chains.length > LIST_CAP && (
                                            <div className="vw-note">{t('preview.molecule.moreRows', { count: summary.chains.length - LIST_CAP })}</div>
                                        )}
                                        <div style={{ display: 'flex', gap: 'var(--space-3)', marginTop: 'var(--space-3)', padding: '0 var(--space-2)' }}>
                                            <button className="ui-tab-btn" onClick={() => setHiddenChains(new Set())}>{t('preview.molecule.showAll')}</button>
                                            <button className="ui-tab-btn" onClick={() => setHiddenChains(new Set(summary.chains.map(c => c.id)))}>{t('preview.molecule.hideAll')}</button>
                                        </div>
                                    </>
                                )}

                                {mol.props.length > 0 && (
                                    <>
                                        <div className="vw-section">{t('preview.molecule.properties')}<span style={{ flex: 1 }} /><span>{mol.props.length}</span></div>
                                        {/* Stacked rather than `.vw-kv`: SDF names are long
                                            (PUBCHEM_MMFF94_PARTIAL_CHARGES) and values are
                                            multi-line, so two columns leave neither room. */}
                                        {mol.props.slice(0, LIST_CAP).map(([k, v], i) => (
                                            <div key={`${k}-${i}`} style={{ padding: 'var(--space-1) var(--space-2) var(--space-2)', minWidth: 0 }}>
                                                <div style={{ color: 'var(--text-muted)', fontSize: 'var(--text-1)', overflowWrap: 'anywhere' }}>{k}</div>
                                                <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '12em', overflowY: 'auto' }}>
                                                    {v.length > 2000 ? `${v.slice(0, 2000)}…` : v}
                                                </div>
                                            </div>
                                        ))}
                                    </>
                                )}
                            </>
                        )}
                    </aside>
                    </>
                )}
            </div>
        </div>
    );
};

export default MoleculePreview;
