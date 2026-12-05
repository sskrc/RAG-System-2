import React, { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { useTranslation } from 'react-i18next';
import { Box, Maximize2 } from 'lucide-react';
import StatusPane from '../../../../common/StatusPane';
import ViewModeTabs from '../../Common/ViewModeTabs';
import { STAGE, hexToInt } from '../../Common/viewerPalette';
import { createThreeHost, type ThreeHost } from '../../Common/threeHost';
import { classColor, rampColor } from './palette';
import type { PointCloud } from './types';
import styles from './CloudView.module.css';

type Mode = 'height' | 'rgb' | 'intensity' | 'class';

function colorsFor(cloud: PointCloud, mode: Mode): Float32Array {
    const n = cloud.count;
    const out = new Float32Array(n * 3);
    if (mode === 'rgb' && cloud.colors) return cloud.colors;
    if (mode === 'class' && cloud.classes) {
        for (let i = 0; i < n; i++) { const c = classColor(cloud.classes[i]); out[i * 3] = c[0] / 255; out[i * 3 + 1] = c[1] / 255; out[i * 3 + 2] = c[2] / 255; }
        return out;
    }
    if (mode === 'intensity' && cloud.intensity) {
        for (let i = 0; i < n; i++) { const v = cloud.intensity[i]; out[i * 3] = v; out[i * 3 + 1] = v; out[i * 3 + 2] = v; }
        return out;
    }
    const lo = cloud.extent.min[2]; const hi = cloud.extent.max[2];
    const mid = (lo + hi) / 2;
    const span = hi - lo || 1;
    for (let i = 0; i < n; i++) {
        const c = rampColor((cloud.positions[i * 3 + 2] + mid - lo) / span);
        out[i * 3] = c[0] / 255; out[i * 3 + 1] = c[1] / 255; out[i * 3 + 2] = c[2] / 255;
    }
    return out;
}

const CloudView: React.FC<{ cloud: PointCloud }> = ({ cloud }) => {
    const { t } = useTranslation();
    const hostRef = useRef<HTMLDivElement>(null);
    const threeRef = useRef<ThreeHost<THREE.PerspectiveCamera> | null>(null);
    const pointsRef = useRef<THREE.Points | null>(null);
    const [glError, setGlError] = useState(false);
    const modes = useMemo<Mode[]>(() => ['height', ...(cloud.colors ? ['rgb' as const] : []), ...(cloud.intensity ? ['intensity' as const] : []), ...(cloud.classes ? ['class' as const] : [])], [cloud]);
    const [mode, setMode] = useState<Mode>(cloud.colors ? 'rgb' : 'height');

    const radius = useMemo(() => {
        const { min, max } = cloud.extent;
        return Math.max(1e-6, Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2);
    }, [cloud]);

    const fit = () => {
        const three = threeRef.current;
        if (!three) return;
        const cam = three.camera;
        const dist = (radius / Math.sin((cam.fov * Math.PI) / 360)) * 1.05;
        cam.up.set(0, 0, 1);
        cam.position.set(-0.6 * dist, -dist * 0.9, 0.55 * dist).setLength(dist);
        cam.near = dist / 1000;
        cam.far = dist * 20;
        cam.updateProjectionMatrix();
        three.controls!.target.set(0, 0, 0);
        cam.lookAt(0, 0, 0);
        three.controls!.update();
        three.invalidate();
    };

    useEffect(() => {
        const host = hostRef.current;
        if (!host) return;
        let three: ThreeHost<THREE.PerspectiveCamera>;
        try {
            three = createThreeHost(host, { camera: new THREE.PerspectiveCamera(40, Math.max(host.clientWidth, 1) / Math.max(host.clientHeight, 1), 0.1, 5000), renderOnDemand: true });
        } catch {
            queueMicrotask(() => setGlError(true));
            return;
        }
        three.renderer.setClearColor(hexToInt(STAGE.ground), 1);
        three.renderer.domElement.style.display = 'block';
        three.renderer.domElement.style.touchAction = 'none';
        three.controls!.enableDamping = true;
        three.controls!.screenSpacePanning = true;
        threeRef.current = three;
        return () => {
            pointsRef.current = null;
            three.dispose();
            threeRef.current = null;
        };
    }, []);

    useEffect(() => {
        const three = threeRef.current;
        if (!three) return;
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(cloud.positions, 3));
        geometry.setAttribute('color', new THREE.BufferAttribute(colorsFor(cloud, modes.includes(mode) ? mode : 'height'), 3));
        const material = new THREE.PointsMaterial({ size: 2, sizeAttenuation: false, vertexColors: true });
        const points = new THREE.Points(geometry, material);
        const old = pointsRef.current;
        if (old) { three.scene.remove(old); old.geometry.dispose(); (old.material as THREE.Material).dispose(); }
        three.scene.add(points);
        pointsRef.current = points;
        three.invalidate();
    }, [cloud, mode, modes]);

    // a new cloud is framed once
    const frame = useEffectEvent(() => fit());
    useEffect(() => { frame(); }, [cloud]);

    return (
        <div className={styles.root}>
            <div className={styles.bar}>
                <ViewModeTabs active={modes.includes(mode) ? mode : 'height'} onChange={setMode} items={modes.map(m => ({ key: m, label: t(`preview.earthSci.colorBy.${m}`) }))} />
                <button type="button" onClick={fit} className="ui-tab-btn" title={t('preview.fitToScreen')} aria-label={t('preview.fitToScreen')}><Maximize2 size={13} /></button>
                <span className="vw-note">{t('preview.earthSci.pointsShown', { shown: cloud.count.toLocaleString(), total: cloud.total.toLocaleString() })}</span>
            </div>
            <div className="vw-stage">
                <div ref={hostRef} className={styles.host} />
                {glError && <StatusPane overlay onMedia stacked padded icon={<Box size={28} />}>{t('preview.earthSci.webglUnavailable')}</StatusPane>}
                <div className="vw-plate vw-plate--bottom-right vw-hint">{t('preview.earthSci.orbitHint')}</div>
            </div>
        </div>
    );
};

export default CloudView;
