import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { useTranslation } from 'react-i18next';
import { Box } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { STAGE, hexToInt } from '../Common/viewerPalette';
import { createThreeHost, type ThreeHost } from '../Common/threeHost';
import { UNKNOWN_BRICK } from './lego/palette';
import styles from './LegoScene.module.css';

// Where each part of a LEGO model sits, as a small coloured box at its placement point. The
// part shapes themselves are LDraw's part library, which is not bundled, so a box stands for
// "a part is here". Parts of the steps before the current one are dimmed.

export interface Marker {
    /** In LDraw's axes (Y points down); the scene turns them upright. */
    x: number;
    y: number;
    z: number;
    step: number;
    hex: string | null;
}

interface LegoSceneProps {
    /** Ordered by step. */
    markers: readonly Marker[];
    /** Markers of this step and the ones before it are drawn. */
    step: number;
    /** Changes when the reader asks to frame the model again. */
    fitToken: number;
}

/** How far toward the ground a marker of an earlier step fades. */
const PAST_FADE = 0.6;
/** Colours darker than this are lifted so a black brick does not vanish into the ground. */
const MIN_LUMINANCE = 0.16;
const BOX = [14, 9, 14] as const;

const LegoScene: React.FC<LegoSceneProps> = ({ markers, step, fitToken }) => {
    const { t } = useTranslation();
    const hostRef = useRef<HTMLDivElement>(null);
    const threeRef = useRef<ThreeHost<THREE.PerspectiveCamera> | null>(null);
    const meshRef = useRef<THREE.InstancedMesh | null>(null);
    const baseRef = useRef<Float32Array>(new Float32Array(0));
    const [glError, setGlError] = useState(false);

    const fit = () => {
        const three = threeRef.current;
        if (!three || markers.length === 0) return;
        const box = new THREE.Box3();
        for (const m of markers) box.expandByPoint(new THREE.Vector3(m.x, -m.y, -m.z));
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());
        const dim = Math.max(size.x, size.y, size.z, 40);
        const cam = three.camera;
        const dist = (dim / (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2))) * 1.7;
        cam.near = Math.max(dim / 1000, 0.5);
        cam.far = Math.max(dim * 100, dist * 8);
        cam.position.set(center.x + dist * 0.8, center.y + dist * 0.7, center.z + dist * 0.9);
        cam.lookAt(center);
        cam.updateProjectionMatrix();
        three.controls!.target.copy(center);
        three.controls!.update();
        three.invalidate();
    };
    const fitRef = useRef(fit);
    useEffect(() => { fitRef.current = fit; });

    useEffect(() => {
        const host = hostRef.current;
        if (!host) return;
        let three: ThreeHost<THREE.PerspectiveCamera>;
        try {
            three = createThreeHost(host, {
                camera: new THREE.PerspectiveCamera(45, Math.max(host.clientWidth, 1) / Math.max(host.clientHeight, 1), 1, 100000),
                renderOnDemand: true,
            });
        } catch {
            queueMicrotask(() => setGlError(true));
            return;
        }
        three.scene.background = new THREE.Color(hexToInt(STAGE.ground));
        three.scene.add(new THREE.HemisphereLight(0xffffff, 0x334155, 1.6));
        const key = new THREE.DirectionalLight(0xffffff, 1.8);
        key.position.set(3, 5, 4);
        three.scene.add(key);
        const grid = new THREE.GridHelper(2000, 50, hexToInt(STAGE.gridMajor), hexToInt(STAGE.gridMinor));
        three.scene.add(grid);
        three.controls!.enableDamping = true;
        threeRef.current = three;
        return () => {
            three.dispose();
            threeRef.current = null;
            meshRef.current = null;
        };
    }, []);

    // The boxes, rebuilt when the set of parts changes.
    useEffect(() => {
        const three = threeRef.current;
        if (!three || markers.length === 0) return;
        const geometry = new THREE.BoxGeometry(...BOX);
        const material = new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0.05 });
        const mesh = new THREE.InstancedMesh(geometry, material, markers.length);
        const base = new Float32Array(markers.length * 3);
        const m4 = new THREE.Matrix4();
        const color = new THREE.Color();
        const white = new THREE.Color(1, 1, 1);
        markers.forEach((m, i) => {
            m4.makeTranslation(m.x, -m.y, -m.z);
            mesh.setMatrixAt(i, m4);
            color.set(m.hex ?? UNKNOWN_BRICK);
            const hsl = { h: 0, s: 0, l: 0 };
            color.getHSL(hsl);
            if (hsl.l < MIN_LUMINANCE) color.lerp(white, MIN_LUMINANCE - hsl.l);
            base[i * 3] = color.r; base[i * 3 + 1] = color.g; base[i * 3 + 2] = color.b;
        });
        baseRef.current = base;
        mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(markers.length * 3), 3);
        three.scene.add(mesh);
        meshRef.current = mesh;
        fitRef.current();
        return () => {
            three.scene.remove(mesh);
            geometry.dispose();
            material.dispose();
            mesh.dispose();
            if (meshRef.current === mesh) meshRef.current = null;
        };
    }, [markers]);

    // Which boxes show, and which are faded.
    useEffect(() => {
        const mesh = meshRef.current;
        const three = threeRef.current;
        if (!mesh || !three || !mesh.instanceColor) return;
        const ground = new THREE.Color(hexToInt(STAGE.ground));
        const c = new THREE.Color();
        let visible = 0;
        for (let i = 0; i < markers.length; i++) {
            if (markers[i].step > step) continue;
            visible = i + 1;
            c.setRGB(baseRef.current[i * 3], baseRef.current[i * 3 + 1], baseRef.current[i * 3 + 2]);
            if (markers[i].step < step) c.lerp(ground, PAST_FADE);
            mesh.setColorAt(i, c);
        }
        mesh.count = visible;
        mesh.instanceColor.needsUpdate = true;
        three.invalidate();
    }, [markers, step]);

    useEffect(() => { if (fitToken > 0) fitRef.current(); }, [fitToken]);

    return (
        <>
            <div ref={hostRef} className={styles.host} />
            {glError && <StatusPane overlay onMedia stacked padded icon={<Box size={28} />}>{t('preview.lego.webglUnavailable')}</StatusPane>}
            {markers.length === 0 && !glError && <StatusPane overlay onMedia stacked padded icon={<Box size={28} />}>{t('preview.lego.nothingToDraw')}</StatusPane>}
        </>
    );
};

export default LegoScene;
