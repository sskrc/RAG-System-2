import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { createThreeHost } from '../Common/threeHost';
import { STAGE, hexToInt } from '../Common/viewerPalette';
import styles from './DccScene.module.css';

interface DccSceneProps {
    object: THREE.Object3D;
}

/** A parsed scene on the 3D stage: lit, framed by its bounding box, orbit controls. */
const DccScene: React.FC<DccSceneProps> = ({ object }) => {
    const containerRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const container = containerRef.current;
        if (!container) return;
        const host = createThreeHost(container, {
            camera: new THREE.PerspectiveCamera(50, 1, 0.01, 1000),
            renderer: { alpha: true },
            renderOnDemand: true,
        });
        host.scene.background = new THREE.Color(hexToInt(STAGE.ground));
        host.scene.add(new THREE.HemisphereLight(0xffffff, 0x444466, 1.1));
        const sun = new THREE.DirectionalLight(0xffffff, 1.6);
        host.scene.add(sun);
        host.scene.add(object);

        const box = new THREE.Box3().setFromObject(object);
        const sphere = box.getBoundingSphere(new THREE.Sphere());
        const radius = Math.max(sphere.radius, 1e-6);
        const distance = (radius / Math.sin(THREE.MathUtils.degToRad(host.camera.fov / 2))) * 1.15;
        host.camera.near = radius / 1000;
        host.camera.far = radius * 100;
        host.camera.position.copy(sphere.center).add(new THREE.Vector3(1, 0.7, 1).normalize().multiplyScalar(distance));
        host.camera.updateProjectionMatrix();
        sun.position.copy(sphere.center).add(new THREE.Vector3(1, 2, 1.5).multiplyScalar(radius));
        if (host.controls) {
            host.controls.target.copy(sphere.center);
            host.controls.update();
        }
        host.invalidate();
        return () => host.dispose();
    }, [object]);

    return <div ref={containerRef} className={styles.stage} />;
};

export default DccScene;
