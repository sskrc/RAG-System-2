/**
 * Acclaim motion capture: the skeleton is an .asf file and the motion an .amc
 * file with the same name next to it.
 *
 *   .asf  :root (order, axis, position, orientation), :bonedata (per bone:
 *         direction, length, axis = the bone's own frame, dof = the channels it
 *         has) and :hierarchy (`parent child child ...`).
 *   .amc  `frame number`, then a line per bone with its dof values.
 *
 * A bone starts where its parent ends, runs `length` along `direction`, and is
 * turned by C M C^-1: M the rotation its dof values make, C the bone's own axis
 * frame. https://research.cs.wisc.edu/graphics/Courses/cs-838-1999/Jeff/ASF-AMC.html
 */
import { boundedCount } from '../../Common/parseLimits';
import {
    IDENTITY, MotionError, formatSeconds, mat3Apply, mat3Mul, mat3Transpose, rotation, type Mat3, type MotionData,
} from './motion';

const MAX_BONES = 1024;
const MAX_FRAMES = 200_000;
const MAX_VALUES = 40_000_000;
const DEFAULT_FPS = 120;

interface Bone {
    name: string;
    parent: number;
    direction: [number, number, number];
    length: number;
    /** C: the bone's frame, from its `axis` angles. */
    frame: Mat3;
    dof: string[];
}

export interface AsfSkeleton {
    bones: Bone[];
    rootOrder: string[];
    rootFrame: Mat3;
    degrees: boolean;
}

/** The rotation of angles (x, y, z) applied in the order of `letters`: the first letter is applied first. */
function eulerInOrder(letters: string[], angles: Record<string, number>, degrees: boolean): Mat3 {
    let m = IDENTITY;
    for (const letter of letters) {
        const key = letter.toLowerCase();
        if (key !== 'x' && key !== 'y' && key !== 'z') continue;
        const angle = angles[key] ?? 0;
        m = mat3Mul(rotation(key, degrees ? (angle * Math.PI) / 180 : angle), m);
    }
    return m;
}

const nums = (words: string[]) => words.map(Number);

export function parseAsf(text: string): AsfSkeleton {
    const lines = text.split(/\r\n|\r|\n/).map((line) => line.trim());
    const bones: Bone[] = [];
    const index = new Map<string, number>();
    let degrees = true;
    let rootOrder = ['TX', 'TY', 'TZ', 'RX', 'RY', 'RZ'];
    let rootFrame = IDENTITY;
    let section = '';
    let current: Partial<Bone> | null = null;
    const hierarchy: string[][] = [];
    let rootAxisOrder = 'XYZ';
    let rootOrientation = [0, 0, 0];

    for (const line of lines) {
        if (!line || line.startsWith('#')) continue;
        if (line.startsWith(':')) {
            section = line.slice(1).split(/\s+/)[0].toLowerCase();
            continue;
        }
        const words = line.split(/\s+/);
        const key = words[0].toLowerCase();
        if (section === 'units') {
            if (key === 'angle') degrees = words[1]?.toLowerCase() !== 'rad';
        } else if (section === 'root') {
            if (key === 'order') rootOrder = words.slice(1);
            else if (key === 'axis') rootAxisOrder = words[1] ?? 'XYZ';
            else if (key === 'orientation') rootOrientation = nums(words.slice(1, 4));
        } else if (section === 'bonedata') {
            if (key === 'begin') {
                current = { dof: [], direction: [0, 0, 0], length: 0, frame: IDENTITY };
            } else if (key === 'end') {
                if (current?.name !== undefined && bones.length < MAX_BONES) {
                    index.set(current.name, bones.length + 1);
                    bones.push({ ...(current as Bone), parent: -1 });
                }
                current = null;
            } else if (current) {
                if (key === 'name') current.name = words[1];
                else if (key === 'direction') current.direction = nums(words.slice(1, 4)) as [number, number, number];
                else if (key === 'length') current.length = Number(words[1]);
                else if (key === 'dof') current.dof = words.slice(1).map((w) => w.toLowerCase());
                else if (key === 'axis') {
                    const [ax, ay, az] = nums(words.slice(1, 4));
                    current.frame = eulerInOrder((words[4] ?? 'XYZ').split(''), { x: ax, y: ay, z: az }, degrees);
                }
            }
        } else if (section === 'hierarchy') {
            if (key !== 'begin' && key !== 'end') hierarchy.push(words);
        }
    }
    if (bones.length === 0) throw new MotionError('no bones');

    // `index` holds 1-based positions so that `root` (not a bone) is the missing key.
    const parentOf = new Map<string, number>();
    for (const [parent, ...children] of hierarchy) {
        const p = (index.get(parent) ?? 0) - 1;
        for (const child of children) parentOf.set(child, p);
    }
    for (const bone of bones) bone.parent = parentOf.get(bone.name) ?? -1;
    // Parents must come first for the pose to be worked out in one pass.
    const ordered: Bone[] = [];
    const placed = new Map<number, number>();
    const visit = (i: number, seen: Set<number>) => {
        if (placed.has(i) || seen.has(i)) return;
        seen.add(i);
        if (bones[i].parent >= 0) visit(bones[i].parent, seen);
        placed.set(i, ordered.length);
        ordered.push(bones[i]);
    };
    bones.forEach((_, i) => visit(i, new Set()));
    for (const bone of ordered) bone.parent = bone.parent >= 0 ? placed.get(bone.parent) ?? -1 : -1;

    rootFrame = eulerInOrder(rootAxisOrder.split(''), { x: rootOrientation[0], y: rootOrientation[1], z: rootOrientation[2] }, degrees);
    return { bones: ordered, rootOrder, rootFrame, degrees };
}

export interface AmcMotion {
    degrees: boolean;
    /** `names[i]` and `frames[f][i]`: the dof values of bone `names[i]` in frame `f`. */
    names: string[];
    frames: Float32Array[][];
}

export function parseAmc(text: string): AmcMotion {
    let degrees = true;
    const names: string[] = [];
    const slot = new Map<string, number>();
    const frames: Float32Array[][] = [];
    let current: Float32Array[] | null = null;
    let values = 0;
    for (const raw of text.split(/\r\n|\r|\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        if (line.startsWith(':')) {
            if (/^:radians/i.test(line)) degrees = false;
            continue;
        }
        const words = line.split(/\s+/);
        if (words.length === 1 && /^\d+$/.test(words[0])) {
            if (frames.length >= MAX_FRAMES || values > MAX_VALUES) break;
            current = [];
            frames.push(current);
            continue;
        }
        if (!current) continue;
        let i = slot.get(words[0]);
        if (i === undefined) {
            i = names.length;
            slot.set(words[0], i);
            names.push(words[0]);
        }
        current[i] = Float32Array.from(words.slice(1), Number);
        values += words.length - 1;
    }
    if (frames.length === 0) throw new MotionError('no frames');
    return { degrees, names, frames };
}

/** The skeleton moved by the motion, as points: the root, then the end of every bone. */
export function acclaimMotion(skeleton: AsfSkeleton, motion: AmcMotion, fps = DEFAULT_FPS): MotionData {
    const { bones, rootOrder, rootFrame } = skeleton;
    const degrees = motion.degrees;
    const slotOf = (name: string) => motion.names.indexOf(name);
    const rootSlot = slotOf('root');
    const boneSlots = bones.map((b) => slotOf(b.name));
    const frameCount = boundedCount(motion.frames.length, motion.frames.length, MAX_FRAMES);
    const rootT = rootFrame;
    const rootInverse = mat3Transpose(rootT);

    const lines = new Uint32Array(bones.length * 2);
    bones.forEach((bone, i) => {
        lines[i * 2] = bone.parent < 0 ? 0 : bone.parent + 1;
        lines[i * 2 + 1] = i + 1;
    });
    const world: Mat3[] = bones.map(() => IDENTITY);

    const fill = (frame: number, out: Float32Array) => {
        const f = motion.frames[Math.min(Math.max(frame, 0), frameCount - 1)];
        const rootValues = f[rootSlot] ?? new Float32Array(0);
        const t = { x: 0, y: 0, z: 0 };
        const r: Record<string, number> = {};
        rootOrder.forEach((channel, k) => {
            const value = rootValues[k] ?? 0;
            const c = channel.toLowerCase();
            if (c === 'tx') t.x = value;
            else if (c === 'ty') t.y = value;
            else if (c === 'tz') t.z = value;
            else if (c.startsWith('r')) r[c[1]] = value;
        });
        const rootLetters = rootOrder.filter((c) => /^r[xyz]$/i.test(c)).map((c) => c[1]);
        const rootRotation = mat3Mul(mat3Mul(rootT, eulerInOrder(rootLetters, r, degrees)), rootInverse);
        out[0] = t.x; out[1] = t.y; out[2] = t.z;
        const shift = [0, 0, 0];
        bones.forEach((bone, i) => {
            const values = f[boneSlots[i]] ?? new Float32Array(0);
            const angles: Record<string, number> = {};
            const letters: string[] = [];
            bone.dof.forEach((channel, k) => {
                if (/^r[xyz]$/.test(channel)) { angles[channel[1]] = values[k] ?? 0; letters.push(channel[1]); }
            });
            const m = eulerInOrder(letters, angles, degrees);
            const local = mat3Mul(mat3Mul(bone.frame, m), mat3Transpose(bone.frame));
            const parentRotation = bone.parent < 0 ? rootRotation : world[bone.parent];
            world[i] = mat3Mul(parentRotation, local);
            mat3Apply(world[i], bone.direction[0] * bone.length, bone.direction[1] * bone.length, bone.direction[2] * bone.length, shift, 0);
            const from = (bone.parent < 0 ? 0 : bone.parent + 1) * 3;
            out[(i + 1) * 3] = out[from] + shift[0];
            out[(i + 1) * 3 + 1] = out[from + 1] + shift[1];
            out[(i + 1) * 3 + 2] = out[from + 2] + shift[2];
        });
    };

    return {
        format: 'ASF/AMC',
        up: 'y',
        frames: frameCount,
        fps,
        pointCount: bones.length + 1,
        lines,
        fill,
        info: [
            ['joints', String(bones.length)],
            ['frames', String(frameCount)],
            ['rate', `${fps} fps`],
            ['duration', formatSeconds(frameCount / fps)],
        ],
        notes: [],
    };
}
