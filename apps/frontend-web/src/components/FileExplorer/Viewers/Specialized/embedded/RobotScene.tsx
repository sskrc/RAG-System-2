import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { createThreeHost, type ThreeHost } from '../../Common/threeHost';
import { STAGE, hexToInt } from '../../Common/viewerPalette';
import { LINK_COLORS, SELECTED_GLOW } from './palette';
import type { RobotDoc, RobotLink, Shape } from './robot';
import styles from './RobotScene.module.css';

// The shapes of a robot description (box, cylinder, sphere, capsule, plane) in
// a three.js scene, z up, every joint at zero. Meshes are not loaded.

const MAX_VISUALS = 5000;

function geometryOf(shape: Shape): THREE.BufferGeometry | null {
    switch (shape.kind) {
        case 'box': return new THREE.BoxGeometry(...shape.size);
        case 'sphere': return new THREE.SphereGeometry(shape.radius, 24, 16);
        // URDF stands cylinders and capsules on the z axis; three stands them on y.
        case 'cylinder': return new THREE.CylinderGeometry(shape.radius, shape.radius, shape.length, 24).rotateX(Math.PI / 2);
        case 'capsule': return new THREE.CapsuleGeometry(shape.radius, Math.max(0, shape.length), 6, 16).rotateX(Math.PI / 2);
        case 'plane': return new THREE.PlaneGeometry(shape.size[0], shape.size[1]);
        default: return null;
    }
}

interface RobotSceneProps {
    doc: RobotDoc;
    /** The link to light up. */
    highlight: RobotLink | null;
}

const RobotScene: React.FC<RobotSceneProps> = ({ doc, highlight }) => {
    const mountRef = useRef<HTMLDivElement>(null);
    const meshesRef = useRef(new Map<RobotLink, THREE.Mesh[]>());

    useEffect(() => {
        const mount = mountRef.current;
        if (!mount) return;
        const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 1000);
        camera.up.set(0, 0, 1);
        const host: ThreeHost<THREE.PerspectiveCamera> = createThreeHost(mount, { camera });
        const { scene } = host;
        scene.background = new THREE.Color(hexToInt(STAGE.ground));
        scene.add(new THREE.AmbientLight(0xffffff, 0.7));
        const sun = new THREE.DirectionalLight(0xffffff, 1.1);
        sun.position.set(3, -4, 6);
        scene.add(sun);
        const meshes = meshesRef.current;
        meshes.clear();
        const box = new THREE.Box3();
        let n = 0;
        const walk = (link: RobotLink) => {
            const own: THREE.Mesh[] = [];
            for (const v of link.visuals) {
                if (n >= MAX_VISUALS) break;
                const geometry = geometryOf(v.shape);
                if (!geometry) continue;
                const color = v.rgba
                    ? new THREE.Color(v.rgba[0], v.rgba[1], v.rgba[2])
                    : new THREE.Color(hexToInt(LINK_COLORS[n % LINK_COLORS.length]));
                const material = new THREE.MeshStandardMaterial({
                    color, roughness: 0.6, metalness: 0.1, side: THREE.DoubleSide,
                    transparent: (v.rgba?.[3] ?? 1) < 1, opacity: v.rgba?.[3] ?? 1,
                });
                const mesh = new THREE.Mesh(geometry, material);
                mesh.position.set(...v.pose.pos);
                mesh.quaternion.set(...v.pose.quat);
                scene.add(mesh);
                own.push(mesh);
                n++;
                if (v.shape.kind !== 'plane' || v.shape.size[0] < 50) box.expandByObject(mesh);
            }
            meshes.set(link, own);
            link.children.forEach(walk);
        };
        doc.roots.forEach(walk);
        if (box.isEmpty()) box.set(new THREE.Vector3(-1, -1, 0), new THREE.Vector3(1, 1, 1));
        const center = box.getCenter(new THREE.Vector3());
        const radius = Math.max(0.05, box.getSize(new THREE.Vector3()).length() / 2);
        const grid = new THREE.GridHelper(Math.max(2, radius * 6), 24, hexToInt(STAGE.gridMajor), hexToInt(STAGE.gridMinor));
        grid.rotation.x = Math.PI / 2;
        scene.add(grid);
        camera.near = radius / 100;
        camera.far = radius * 200;
        camera.position.set(center.x + radius * 1.8, center.y - radius * 2.2, center.z + radius * 1.4);
        camera.updateProjectionMatrix();
        host.controls?.target.copy(center);
        host.controls?.update();
        return () => {
            meshes.clear();
            host.dispose();
        };
    }, [doc]);

    useEffect(() => {
        for (const [link, list] of meshesRef.current) {
            for (const m of list) (m.material as THREE.MeshStandardMaterial).emissive.setHex(link === highlight ? hexToInt(SELECTED_GLOW) : 0);
        }
    }, [highlight, doc]);

    return <div ref={mountRef} className={`vw-stage vw-stage--grab ${styles.mount}`} />;
};

export default RobotScene;
