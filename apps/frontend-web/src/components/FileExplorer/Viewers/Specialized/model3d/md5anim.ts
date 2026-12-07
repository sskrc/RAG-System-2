import * as THREE from 'three';
import { MAX_POINTS, zUpToYUp } from './build';
import { MODEL_COLOR } from './palette';

// id Tech 4 .md5anim: a skeleton (joints with parents) and, per frame, the changes to a base pose.
// It carries no surface, so the skeleton itself is drawn, a line from each joint to its parent, and
// the frames play as a looping clip (each frame is a morph target of the line set).

interface Joint { parent: number; flags: number; start: number }

const number = (s: string) => Number(s);

export function parseMd5Anim(text: string): { object: THREE.Object3D; animations: THREE.AnimationClip[] } {
    if (!/^MD5Version\s+10/m.test(text)) throw new Error('Not an MD5 animation');
    const header = (key: string) => {
        const m = new RegExp(`^\\s*${key}\\s+(\\S+)`, 'm').exec(text);
        return m ? number(m[1]) : NaN;
    };
    const numFrames = header('numFrames');
    const numJoints = header('numJoints');
    const frameRate = header('frameRate') || 24;
    const components = header('numAnimatedComponents');
    if (!(numFrames >= 1) || !(numJoints >= 1) || !(components >= 0)) throw new Error('Missing frame or joint counts');
    if (numFrames * numJoints * 6 > MAX_POINTS) throw new Error('The animation is too large to draw');

    const block = (name: string): string => {
        const m = new RegExp(`^\\s*${name}\\s*\\{([\\s\\S]*?)^\\s*\\}`, 'm').exec(text);
        if (!m) throw new Error(`No ${name} block`);
        return m[1];
    };
    const joints: Joint[] = [];
    for (const m of block('hierarchy').matchAll(/"[^"]*"\s+(-?\d+)\s+(\d+)\s+(\d+)/g)) {
        joints.push({ parent: Number(m[1]), flags: Number(m[2]), start: Number(m[3]) });
    }
    if (joints.length !== numJoints) throw new Error('The hierarchy does not match numJoints');
    const triples = /\(\s*(\S+)\s+(\S+)\s+(\S+)\s*\)\s*\(\s*(\S+)\s+(\S+)\s+(\S+)\s*\)/g;
    const base = [...block('baseframe').matchAll(triples)].map((m) => m.slice(1, 7).map(number));
    if (base.length !== numJoints) throw new Error('The baseframe does not match numJoints');

    const frames: number[][] = [];
    for (const m of text.matchAll(/^\s*frame\s+(\d+)\s*\{([\s\S]*?)^\s*\}/gm)) {
        const values = m[2].trim().split(/\s+/).map(number);
        frames[Number(m[1])] = values;
    }
    for (let f = 0; f < numFrames; f++) if (!frames[f] || frames[f].length < components) throw new Error(`Frame ${f} is missing or short`);

    // Joint positions are relative to the parent; walk them into the model's space (parents come first).
    const pos = new Float32Array(numFrames * numJoints * 3);
    const quats: THREE.Quaternion[] = [];
    const tmp = new THREE.Vector3();
    for (let f = 0; f < numFrames; f++) {
        quats.length = 0;
        for (let j = 0; j < numJoints; j++) {
            const { parent, flags, start } = joints[j];
            const v = base[j].slice();
            let k = start;
            for (let bit = 0; bit < 6; bit++) if (flags & (1 << bit)) v[bit] = frames[f][k++];
            const w2 = 1 - v[3] * v[3] - v[4] * v[4] - v[5] * v[5];
            const q = new THREE.Quaternion(v[3], v[4], v[5], w2 < 0 ? 0 : -Math.sqrt(w2));
            tmp.set(v[0], v[1], v[2]);
            if (parent >= 0 && parent < j) {
                const p = quats[parent];
                tmp.applyQuaternion(p).add(new THREE.Vector3().fromArray(pos, (f * numJoints + parent) * 3));
                q.premultiply(p).normalize();
            }
            quats.push(q);
            tmp.toArray(pos, (f * numJoints + j) * 3);
        }
    }

    // One segment per joint that has a parent.
    const bones = joints.map((j, i) => [i, j.parent] as const).filter(([i, p]) => p >= 0 && p < i);
    if (bones.length === 0) throw new Error('The skeleton has a single joint');
    const frameLines = (f: number): Float32Array => {
        const out = new Float32Array(bones.length * 6);
        bones.forEach(([i, p], n) => {
            for (let k = 0; k < 3; k++) {
                out[n * 6 + k] = pos[(f * numJoints + i) * 3 + k];
                out[n * 6 + 3 + k] = pos[(f * numJoints + p) * 3 + k];
            }
        });
        return out;
    };
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(frameLines(0), 3));
    const targets: THREE.BufferAttribute[] = [];
    for (let f = 0; f < numFrames; f++) {
        const attr = new THREE.BufferAttribute(frameLines(f), 3);
        attr.name = `frame${f}`;
        targets.push(attr);
    }
    geometry.morphAttributes.position = targets;
    const lines = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: MODEL_COLOR }));
    lines.frustumCulled = false;
    lines.updateMorphTargets();
    lines.name = 'skeleton';

    const group = new THREE.Group();
    group.add(lines);
    zUpToYUp(group);
    const clip = THREE.AnimationClip.CreateFromMorphTargetSequence('animation', targets.map((a) => ({ name: a.name, vertices: [] })), frameRate, false);
    clip.tracks.forEach((t) => { t.name = `${lines.uuid}${t.name}`; });
    return { object: group, animations: numFrames > 1 ? [clip] : [] };
}
