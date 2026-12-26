import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import * as THREE from 'three';
import { Box, Maximize2, PanelRight, Spline } from 'lucide-react';
import { NARROW_BREAKPOINT, useElementWidth, usePanelOpen } from '../Common/useElementWidth';
import { STAGE, hexToInt } from '../Common/viewerPalette';
import { createThreeHost, type ThreeHost } from '../Common/threeHost';
import StatusPane from '../../../common/StatusPane';
import ViewerPanel from '../Common/ViewerPanel';
import { useContentUrl } from '../Common/ShareContext';
import { fetchHead } from '../../../../lib/rangeBuffer';
import { TractError, parseTck, parseTrk, type Tractogram } from './tractography/streamlines';
import { DRAW_VERTEX_BUDGET, boundsOf, buildLines, lengthStats, type BuiltLines } from './tractography/scene';
import styles from './TractographyPreview.module.css';

// Tractography viewer: TrackVis .trk and MRtrix .tck streamlines as three.js
// lines coloured by local direction (red = left-right, green = front-back,
// blue = up-down). Many streamlines are thinned to a draw budget; a slider
// shows more or fewer.

interface TractographyPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

/** The file is read as far as this many bytes. */
const MAX_BYTES = 512 * 1024 * 1024;

interface LoadResult { key: string; tract?: Tractogram; error?: { code: string; detail?: string } }

const fmt = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(1));

const TractographyPreview: React.FC<TractographyPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const { t } = useTranslation();
    const rootRef = useRef<HTMLDivElement>(null);
    const hostRef = useRef<HTMLDivElement>(null);
    const width = useElementWidth(rootRef);
    const narrow = width > 0 && width < NARROW_BREAKPOINT;
    const panel = usePanelOpen(narrow);

    const loadKey = `${contentUrl}\u0000${filename}`;
    const [result, setResult] = useState<LoadResult | null>(null);
    const [glError, setGlError] = useState(false);
    // The share of streamlines drawn, as a percent; null until the user moves the slider (then the budget decides).
    const [percent, setPercent] = useState<number | null>(null);
    const threeRef = useRef<{ three: ThreeHost<THREE.PerspectiveCamera>; built: BuiltLines | null } | null>(null);

    const current = result && result.key === loadKey ? result : null;
    const tract = current?.tract ?? null;
    const error = current?.error ?? null;
    const loading = !current;

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        (async () => {
            try {
                const head = await fetchHead(contentUrl, MAX_BYTES, { signal });
                if (signal.aborted) return;
                await new Promise(r => setTimeout(r, 0));
                const lower = filename.toLowerCase();
                const parsed = lower.endsWith('.tck') ? parseTck(head.bytes, head.truncated) : parseTrk(head.bytes, head.truncated);
                if (signal.aborted) return;
                setPercent(null);
                setResult({ key: loadKey, tract: parsed });
            } catch (e) {
                if (signal.aborted) return;
                setResult({
                    key: loadKey,
                    error: e instanceof TractError ? { code: e.code, detail: e.detail } : { code: 'OTHER', detail: e instanceof Error ? e.message : String(e) },
                });
            }
        })();
        return () => controller.abort();
    }, [contentUrl, filename, loadKey]);

    const lines = tract ? tract.starts.length - 1 : 0;
    const segments = tract ? tract.points.length / 3 - lines : 0;
    const autoPercent = segments > 0 ? Math.max(1, Math.min(100, Math.floor((100 * (DRAW_VERTEX_BUDGET / 2)) / segments))) : 100;
    const shownPercent = percent ?? autoPercent;
    const stats = useMemo(() => (tract ? lengthStats(tract) : null), [tract]);

    // ───────────── three.js scene (lifetime = component) ─────────────
    useEffect(() => {
        const host = hostRef.current;
        if (!host) return;
        const w0 = Math.max(host.clientWidth, 1), h0 = Math.max(host.clientHeight, 1);
        let three: ThreeHost<THREE.PerspectiveCamera>;
        try {
            three = createThreeHost(host, { camera: new THREE.PerspectiveCamera(40, w0 / h0, 0.1, 5000), renderOnDemand: true });
        } catch {
            queueMicrotask(() => setGlError(true));
            return;
        }
        three.renderer.setClearColor(hexToInt(STAGE.ground), 1);
        three.renderer.domElement.style.display = 'block';
        three.renderer.domElement.style.touchAction = 'none';
        const controls = three.controls!;
        controls.enableDamping = true;
        controls.dampingFactor = 0.1;
        controls.screenSpacePanning = true;
        const state: { three: ThreeHost<THREE.PerspectiveCamera>; built: BuiltLines | null } = { three, built: null };
        threeRef.current = state;
        return () => {
            if (state.built) { three.scene.remove(state.built.object); state.built.dispose(); }
            three.dispose();
            threeRef.current = null;
        };
    }, []);

    const fitView = (t0: Tractogram) => {
        const s = threeRef.current;
        if (!s) return;
        const { center, radius } = boundsOf(t0);
        const cam = s.three.camera;
        const halfV = (cam.fov * Math.PI) / 360;
        const halfH = Math.atan(Math.tan(halfV) * cam.aspect);
        const dist = (radius / Math.sin(Math.min(halfV, halfH))) * 1.05;
        // Z is up; the first view is from the front-left, a little above.
        cam.up.set(0, 0, 1);
        const dir = new THREE.Vector3(-0.6, -1, 0.45).normalize();
        s.three.controls!.target.copy(center);
        cam.position.copy(center).addScaledVector(dir, dist);
        cam.near = Math.max(dist / 500, 0.01);
        cam.far = dist * 6 + radius * 4;
        cam.updateProjectionMatrix();
        cam.lookAt(center);
        s.three.controls!.update();
        s.three.invalidate();
    };

    const fittedRef = useRef<Tractogram | null>(null);

    useEffect(() => {
        const s = threeRef.current;
        if (!s) return;
        if (s.built) { s.three.scene.remove(s.built.object); s.built.dispose(); s.built = null; }
        if (tract) {
            s.built = buildLines(tract, shownPercent / 100);
            s.three.scene.add(s.built.object);
            if (fittedRef.current !== tract) {
                fittedRef.current = tract;
                fitView(tract);
            }
        }
        s.three.invalidate();
    }, [tract, shownPercent]);

    const errorText = (e: { code: string; detail?: string }): string => {
        switch (e.code) {
            case 'NOT_TRACT': return t('preview.tractography.errNotTract');
            case 'TRUNCATED': return t('preview.tractography.errTruncated');
            case 'BAD_HEADER': return t('preview.tractography.errHeader', { detail: e.detail ?? '' });
            case 'UNSUPPORTED': return t('preview.tractography.errUnsupported', { detail: e.detail ?? '' });
            default: return t('preview.tractography.errGeneric', { message: e.detail ?? '' });
        }
    };

    const drawn = Math.max(1, Math.round(lines * (shownPercent / 100)));

    return (
        <div ref={rootRef} className="vw-shell">
            <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                <Spline size={15} />
                <span className="vw-bar-title">{filename}</span>
                {tract && !narrow && (
                    <span className="vw-bar-note ui-text-ellipsis">
                        {tract.format} · {t('preview.tractography.lineCount', { count: lines })}
                    </span>
                )}
                {tract && (
                    <div className="vw-bar-actions">
                        <button onClick={() => fitView(tract)} title={t('preview.fitToScreen')} className="ui-tab-btn">
                            <Maximize2 size={13} />{!narrow && <> {t('preview.fitToScreen')}</>}
                        </button>
                        <button type="button" onClick={panel.toggle} aria-expanded={panel.open} title={t('preview.tractography.togglePanel')} aria-label={t('preview.tractography.togglePanel')} className={`ui-tab-btn${panel.open ? ' is-active' : ''}`}>
                            <PanelRight size={13} />
                        </button>
                    </div>
                )}
            </div>

            <div className={styles.mainArea}>
                <div className="vw-stage">
                    <div ref={hostRef} className={styles.canvasHost} />
                    {loading && <StatusPane tone="loading" overlay onMedia>{t('preview.tractography.loading')}</StatusPane>}
                    {error && <StatusPane tone="error" overlay onMedia>{errorText(error)}</StatusPane>}
                    {glError && <StatusPane overlay onMedia stacked padded icon={<Box size={28} />}>{t('preview.tractography.webglUnavailable')}</StatusPane>}
                    {tract && !narrow && (
                        <div className={`vw-plate vw-plate--bottom-left vw-plate-dim ${styles.statsPlate}`}>
                            <span>{t('preview.tractography.drawn', { drawn, total: lines })}</span>
                            {tract.truncated && <span className="vw-plate-warning">{t('preview.tractography.truncated')}</span>}
                        </div>
                    )}
                    {tract && !narrow && (
                        <div className="vw-plate vw-plate--bottom-right vw-hint">{t('preview.tractography.orbitHint')}</div>
                    )}
                </div>

                {panel.open && tract && stats && (
                    <ViewerPanel drawer={narrow} onClose={panel.close} className="vw-scroll">
                        <div className="vw-section">{t('preview.tractography.display')}</div>
                        <div className="vw-kv">
                            <span className="vw-kv-key">{t('preview.tractography.density')}</span>
                            <span className="vw-kv-value">{shownPercent} %</span>
                        </div>
                        <input
                            type="range" min={1} max={100} step={1} value={shownPercent}
                            onChange={e => setPercent(+e.target.value)}
                            className={styles.slider}
                            aria-label={t('preview.tractography.density')}
                        />
                        <div className="vw-note">{t('preview.tractography.colourNote')}</div>

                        <div className="vw-section">{t('preview.tractography.header')}</div>
                        <div className="vw-kv">
                            <span className="vw-kv-key">{t('preview.tractography.format')}</span>
                            <span className="vw-kv-value">{tract.format}</span>
                            <span className="vw-kv-key">{t('preview.tractography.streamlines')}</span>
                            <span className="vw-kv-value">{lines}{tract.declared && tract.declared !== lines ? ` / ${tract.declared}` : ''}</span>
                            <span className="vw-kv-key">{t('preview.tractography.points')}</span>
                            <span className="vw-kv-value">{tract.points.length / 3}</span>
                            <span className="vw-kv-key">{t('preview.tractography.meanLength')}</span>
                            <span className="vw-kv-value">{fmt(stats.meanLength)} mm</span>
                            <span className="vw-kv-key">{t('preview.tractography.maxLength')}</span>
                            <span className="vw-kv-value">{fmt(stats.maxLength)} mm</span>
                            <span className="vw-kv-key">{t('preview.tractography.space')}</span>
                            <span className="vw-kv-value">{tract.world ? 'RAS mm' : t('preview.tractography.fileSpace')}</span>
                            {tract.info.map(([k, v]) => (
                                <React.Fragment key={k}><span className="vw-kv-key">{k}</span><span className="vw-kv-value">{v}</span></React.Fragment>
                            ))}
                        </div>
                        {tract.truncated && <div className="vw-note">{t('preview.tractography.truncated')}</div>}
                    </ViewerPanel>
                )}
            </div>
        </div>
    );
};

export default TractographyPreview;
