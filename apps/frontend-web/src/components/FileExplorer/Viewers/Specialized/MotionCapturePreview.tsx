import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import * as THREE from 'three';
import { Pause, Play } from 'lucide-react';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { fetchHead } from '../../../../lib/rangeBuffer';
import { useFileUrls } from '../Common/ShareContext';
import { STAGE, hexToInt } from '../Common/viewerPalette';
import { createThreeHost } from '../Common/threeHost';
import StatusPane from '../../../common/StatusPane';
import { parseBvh } from './model3dExtra/bvh';
import { acclaimMotion, parseAmc, parseAsf, type AmcMotion } from './model3dExtra/acclaim';
import { parseC3d } from './model3dExtra/c3d';
import { MOTION_COLORS } from './model3dExtra/palette';
import { osimReport, parseMotionTable, parseOsim, parseTrc, sniffOpenSim, type MotionTable } from './model3dExtra/opensim';
import ReportView from './ReportView';
import OpenSimCurves from './OpenSimCurves';
import type { Report } from './gameAsset/report';
import { sampleFrames, type MotionData } from './model3dExtra/motion';
import styles from './MotionCapturePreview.module.css';

interface MotionCapturePreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const MAX_BYTES = 128 * 1024 * 1024;
const MAX_SKELETON_BYTES = 4 * 1024 * 1024;
const SAMPLE_FRAMES_FOR_EXTENT = 150;
const TABLE_ROWS = 400;

type Loaded =
    | { kind: 'scene'; motion: MotionData; skeleton: string | null; analog?: MotionTable | null }
    | { kind: 'angles'; amc: AmcMotion }
    | { kind: 'curves'; table: MotionTable }
    | { kind: 'model'; report: Report };

type Result = { key: string; loaded?: Loaded; error?: string };

const decode = (bytes: Uint8Array) => new TextDecoder('utf-8').decode(bytes);

/** The skeleton file next to an .amc: the same name with .asf (or .ASF). */
async function readSkeleton(urlOf: (name: string) => string, filename: string, signal: AbortSignal): Promise<{ name: string; text: string } | null> {
    const own = filename.split('/').pop() ?? filename;
    const stem = own.replace(/\.[^.]+$/, '');
    for (const ext of ['asf', 'ASF']) {
        const name = `${stem}.${ext}`;
        try {
            const read = await fetchHead(urlOf(name), MAX_SKELETON_BYTES, { signal });
            return { name, text: decode(read.bytes) };
        } catch (error) {
            if (signal.aborted) throw error;
            // not there; try the next spelling
        }
    }
    return null;
}

async function load(url: string, urlOf: (name: string) => string, filename: string, label: (key: string) => string, signal: AbortSignal): Promise<Loaded> {
    const ext = (filename.split('.').pop() ?? '').toLowerCase();
    const head = await fetchHead(url, MAX_BYTES, { signal });
    if (ext === 'c3d') {
        const c3d = parseC3d(head.bytes);
        return { kind: 'scene', motion: c3d.motion, skeleton: null, analog: c3d.analog };
    }
    if ((ext === 'trc' || ext === 'sto') && !sniffOpenSim(head.bytes, filename)) throw new Error('not an OpenSim file');
    if (ext === 'trc') return { kind: 'scene', motion: parseTrc(decode(head.bytes)), skeleton: null };
    if (ext === 'mot' || ext === 'sto') return { kind: 'curves', table: parseMotionTable(decode(head.bytes)) };
    if (ext === 'osim') {
        const text = decode(head.bytes);
        return { kind: 'model', report: osimReport(parseOsim(text), label, filename.split('/').pop() ?? filename) };
    }
    if (ext === 'amc') {
        const amc = parseAmc(decode(head.bytes));
        const asf = await readSkeleton(urlOf, filename, signal);
        if (!asf) return { kind: 'angles', amc };
        return { kind: 'scene', motion: acclaimMotion(parseAsf(asf.text), amc), skeleton: asf.name };
    }
    return { kind: 'scene', motion: parseBvh(decode(head.bytes)), skeleton: null };
}

const MotionScene: React.FC<{ motion: MotionData; skeleton: string | null }> = ({ motion, skeleton }) => {
    const { t } = useTranslation();
    const mountRef = useRef<HTMLDivElement>(null);
    const [frame, setFrame] = useState(0);
    const [playing, setPlaying] = useState(true);
    const playingRef = useRef(true);
    const timeRef = useRef(0);
    const seekRef = useRef<((frame: number) => void) | null>(null);

    useEffect(() => {
        playingRef.current = playing;
    }, [playing]);

    useEffect(() => {
        const container = mountRef.current;
        if (!container) return;
        const up = motion.up === 'z' ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
        const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 1e7);
        camera.up.copy(up);
        const host = createThreeHost(container, { camera, renderer: { alpha: true }, renderOnDemand: true });
        host.scene.background = new THREE.Color(hexToInt(STAGE.ground));

        const points = new Float32Array(motion.pointCount * 3);
        const lineCount = motion.lines.length / 2;

        // The extent of the whole clip, so the camera does not have to chase the subject.
        const min = new THREE.Vector3(Infinity, Infinity, Infinity);
        const max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
        for (const f of sampleFrames(motion.frames, SAMPLE_FRAMES_FOR_EXTENT)) {
            motion.fill(f, points);
            for (let i = 0; i < points.length; i += 3) {
                if (!Number.isFinite(points[i] + points[i + 1] + points[i + 2])) continue;
                min.min(new THREE.Vector3(points[i], points[i + 1], points[i + 2]));
                max.max(new THREE.Vector3(points[i], points[i + 1], points[i + 2]));
            }
        }
        if (!Number.isFinite(min.x)) { min.set(-1, -1, -1); max.set(1, 1, 1); }
        const center = min.clone().add(max).multiplyScalar(0.5);
        const extent = Math.max(max.x - min.x, max.y - min.y, max.z - min.z, 1e-6);

        const pointGeometry = new THREE.BufferGeometry();
        pointGeometry.setAttribute('position', new THREE.BufferAttribute(points, 3));
        const isMarkers = lineCount === 0;
        const pointObject = new THREE.Points(pointGeometry, new THREE.PointsMaterial({
            color: isMarkers ? MOTION_COLORS.marker : MOTION_COLORS.joint,
            size: isMarkers ? 5 : 6,
            sizeAttenuation: false,
        }));
        pointObject.frustumCulled = false;
        host.scene.add(pointObject);

        const lineArray = new Float32Array(lineCount * 6);
        const lineGeometry = new THREE.BufferGeometry();
        lineGeometry.setAttribute('position', new THREE.BufferAttribute(lineArray, 3));
        const lineObject = new THREE.LineSegments(lineGeometry, new THREE.LineBasicMaterial({ color: MOTION_COLORS.bone }));
        lineObject.frustumCulled = false;
        host.scene.add(lineObject);

        // A clip with missing markers has NaN positions, and three would compute a NaN bounding sphere from them (and log it) when it sorts the draw:
        // the objects are never culled, so give them the clip's extent.
        const bounds = new THREE.Sphere(center.clone(), extent * 2);
        pointGeometry.boundingSphere = bounds;
        lineGeometry.boundingSphere = bounds.clone();

        const grid = new THREE.GridHelper(extent * 3, 20, hexToInt(STAGE.gridMajor), hexToInt(STAGE.gridMinor));
        if (motion.up === 'z') {
            grid.rotation.x = Math.PI / 2;
            grid.position.set(center.x, center.y, min.z);
        } else {
            grid.position.set(center.x, min.y, center.z);
        }
        host.scene.add(grid);

        const draw = (f: number) => {
            motion.fill(f, points);
            for (let l = 0; l < lineCount; l++) {
                const a = motion.lines[l * 2] * 3;
                const b = motion.lines[l * 2 + 1] * 3;
                lineArray.set(points.subarray(a, a + 3), l * 6);
                lineArray.set(points.subarray(b, b + 3), l * 6 + 3);
            }
            pointGeometry.attributes.position.needsUpdate = true;
            lineGeometry.attributes.position.needsUpdate = true;
            // A moving subject is not given a bounding sphere of its first pose.
            host.invalidate();
        };

        const distance = extent * 1.8;
        const side = new THREE.Vector3(1, 0, 1).normalize();
        camera.position.copy(center).addScaledVector(motion.up === 'z' ? new THREE.Vector3(side.x, -side.z, 0.5) : new THREE.Vector3(side.x, 0.35, side.z), distance);
        camera.near = extent / 1000;
        camera.far = extent * 100;
        camera.updateProjectionMatrix();
        host.controls!.target.copy(center);
        host.controls!.enableDamping = true;
        host.controls!.update();

        let shown = -1;
        const seek = (f: number) => {
            const clamped = Math.min(Math.max(Math.round(f), 0), motion.frames - 1);
            timeRef.current = clamped / motion.fps;
            if (clamped === shown) return;
            shown = clamped;
            draw(clamped);
            setFrame(clamped);
        };
        seekRef.current = seek;
        seek(0);
        const stopFrames = host.onFrame((delta) => {
            if (!playingRef.current || motion.frames < 2) return;
            const duration = motion.frames / motion.fps;
            timeRef.current = (timeRef.current + delta) % duration;
            const f = Math.min(Math.floor(timeRef.current * motion.fps), motion.frames - 1);
            if (f !== shown) {
                shown = f;
                draw(f);
                setFrame(f);
            }
        });
        // The frame loop keeps the camera moving while the clip plays; once paused it only draws on change.
        return () => {
            stopFrames();
            seekRef.current = null;
            host.dispose();
        };
    }, [motion]);

    const duration = motion.frames / motion.fps;
    return (
        <div className={`vw-stage vw-stage--grab ${styles.stage}`}>
            <div ref={mountRef} className={styles.mount} />
            <div className={`vw-plate vw-plate--block vw-plate--top-left ${styles.infoPlate}`}>
                {motion.info.map(([label, value]) => (
                    <React.Fragment key={label}>
                        <span className="vw-plate-dim">{t(`preview.model3dExtra.info.${label}`)}</span>
                        <span className={styles.infoValue}>{value}</span>
                    </React.Fragment>
                ))}
                {skeleton && (
                    <>
                        <span className="vw-plate-dim">{t('preview.model3dExtra.info.skeleton')}</span>
                        <span className={styles.infoValue}>{skeleton}</span>
                    </>
                )}
                {motion.notes.map((note) => (
                    <span key={note} className={`vw-plate-warning ${styles.infoValue}`}>{t(`preview.model3dExtra.note.${note}`)}</span>
                ))}
            </div>
            <div className={`vw-plate vw-plate--bottom ${styles.transport}`}>
                <button
                    type="button"
                    className="vw-media-btn"
                    aria-label={playing ? t('preview.model3dExtra.pause') : t('preview.model3dExtra.play')}
                    title={playing ? t('preview.model3dExtra.pause') : t('preview.model3dExtra.play')}
                    onClick={() => setPlaying((p) => !p)}
                >
                    {playing ? <Pause size={16} /> : <Play size={16} />}
                </button>
                <input
                    type="range"
                    className={styles.slider}
                    min={0}
                    max={Math.max(motion.frames - 1, 0)}
                    step={1}
                    value={frame}
                    aria-label={t('preview.model3dExtra.position')}
                    onChange={(e) => seekRef.current?.(Number(e.target.value))}
                />
                <span className={styles.time}>{(frame / motion.fps).toFixed(2)} / {duration.toFixed(2)} s</span>
            </div>
        </div>
    );
};

const AngleTable: React.FC<{ amc: AmcMotion }> = ({ amc }) => {
    const { t } = useTranslation();
    const [frame, setFrame] = useState(0);
    const current = amc.frames[frame] ?? [];
    const rows = amc.names.slice(0, TABLE_ROWS);
    return (
        <div className={styles.tablePane}>
            <div className={styles.notice}>{t('preview.model3dExtra.skeletonMissing')}</div>
            <div className={styles.tableControls}>
                <input
                    type="range"
                    className={styles.tableSlider}
                    min={0}
                    max={amc.frames.length - 1}
                    step={1}
                    value={frame}
                    aria-label={t('preview.model3dExtra.position')}
                    onChange={(e) => setFrame(Number(e.target.value))}
                />
                <span>{t('preview.model3dExtra.frameOf', { frame: frame + 1, count: amc.frames.length })}</span>
            </div>
            <div className={styles.tableScroll}>
                <table className={styles.table}>
                    <thead>
                        <tr>
                            <th className={styles.headCell}>{t('preview.model3dExtra.joint')}</th>
                            <th className={styles.headCell}>{t(amc.degrees ? 'preview.model3dExtra.valuesDegrees' : 'preview.model3dExtra.valuesRadians')}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map((name, i) => (
                            <tr key={name}>
                                <td className={styles.cell}>{name}</td>
                                <td className={styles.cell}>{Array.from(current[i] ?? [], (v) => v.toFixed(2)).join('  ')}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </div>
    );
};

/** A C3D with analog channels: the markers, or the force plates and EMG as curves. */
const MarkersAndAnalog: React.FC<{ motion: MotionData; table: MotionTable }> = ({ motion, table }) => {
    const { t } = useTranslation();
    const [tab, setTab] = useState<'markers' | 'analog'>('markers');
    return (
        <div className={styles.tabbed}>
            <div className={styles.tabBar}>
                <ViewModeTabs<'markers' | 'analog'>
                    active={tab}
                    items={[{ key: 'markers', label: t('preview.model3dExtra.tabMarkers') }, { key: 'analog', label: t('preview.model3dExtra.tabAnalog', { count: table.names.length }) }]}
                    onChange={setTab}
                />
            </div>
            <div className={styles.tabBody}>
                {tab === 'markers' ? <MotionScene motion={motion} skeleton={null} /> : <OpenSimCurves table={table} />}
            </div>
        </div>
    );
};

const MotionCapturePreview: React.FC<MotionCapturePreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken });
    const key = `${fileUuid}:${filename}`;
    const [result, setResult] = useState<Result | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        load(urls.contentUrl(fileUuid), (name) => urls.relativeAssetUrl(fileUuid, name), filename, (k) => t(`preview.opensim.${k}`), signal).then(
            (loaded) => { if (!signal.aborted) setResult({ key, loaded }); },
            (error: unknown) => { if (!signal.aborted) setResult({ key, error: error instanceof Error ? error.message : String(error) }); },
        );
        return () => controller.abort();
    }, [key, urls, fileUuid, filename, t]);

    if (!result || result.key !== key) return <StatusPane tone="loading">{t('preview.model3dExtra.loading')}</StatusPane>;
    if (result.error !== undefined || !result.loaded) {
        return <StatusPane tone="error">{t('preview.model3dExtra.readFailed', { detail: result.error ?? '' })}</StatusPane>;
    }
    const loaded = result.loaded;
    if (loaded.kind === 'scene') {
        return loaded.analog ? <MarkersAndAnalog motion={loaded.motion} table={loaded.analog} /> : <MotionScene motion={loaded.motion} skeleton={loaded.skeleton} />;
    }
    if (loaded.kind === 'curves') return <OpenSimCurves table={loaded.table} />;
    if (loaded.kind === 'model') return <ReportView filename={filename} report={loaded.report} />;
    return <AngleTable amc={loaded.amc} />;
};

export default MotionCapturePreview;
