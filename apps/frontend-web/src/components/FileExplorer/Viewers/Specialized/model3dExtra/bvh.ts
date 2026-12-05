/**
 * Biovision Hierarchy (.bvh): a text file with the skeleton (HIERARCHY: ROOT /
 * JOINT / End Site, each with an OFFSET and its CHANNELS) and then one line of
 * channel values per frame (MOTION). The pose of a frame is worked out by
 * walking the hierarchy: a joint sits at its parent's position plus its offset
 * (and any position channels), turned by the rotations applied in the order
 * the channels are listed.
 */
import { boundedCount } from '../../Common/parseLimits';
import {
    IDENTITY, MotionError, formatSeconds, mat3Apply, mat3Mul, rotation, type Mat3, type MotionData,
} from './motion';

const MAX_JOINTS = 4096;
const MAX_FRAMES = 200_000;
const MAX_VALUES = 40_000_000;

interface Joint {
    name: string;
    parent: number;
    offset: [number, number, number];
    channels: string[];
    /** First channel of this joint in a frame's row. */
    first: number;
}

const ROTATION_CHANNEL = /^([xyz])rotation$/i;
const POSITION_CHANNEL = /^([xyz])position$/i;

export function parseBvh(text: string): MotionData {
    const tokens = text.split(/\s+/).filter((token) => token.length > 0);
    let at = 0;
    const next = () => {
        if (at >= tokens.length) throw new MotionError('unexpected end of file');
        return tokens[at++];
    };
    const expect = (word: string) => {
        const got = next();
        if (got.toUpperCase() !== word) throw new MotionError(`expected ${word}, found ${got}`);
    };
    const number = () => {
        const value = Number(next());
        if (!Number.isFinite(value)) throw new MotionError('a number was expected');
        return value;
    };

    expect('HIERARCHY');
    const joints: Joint[] = [];
    let channelCount = 0;
    // Reads `{ OFFSET .. [CHANNELS ..] children }` of the joint just named.
    const readBody = (index: number) => {
        expect('{');
        for (;;) {
            const word = next().toUpperCase();
            if (word === '}') return;
            if (word === 'OFFSET') {
                joints[index].offset = [number(), number(), number()];
            } else if (word === 'CHANNELS') {
                const count = boundedCount(number(), tokens.length - at, 24);
                joints[index].first = channelCount;
                joints[index].channels = Array.from({ length: count }, next);
                channelCount += count;
            } else if (word === 'JOINT' || word === 'END') {
                if (word === 'END') expect('SITE');
                if (joints.length >= MAX_JOINTS) throw new MotionError('too many joints');
                const name = word === 'END' ? `${joints[index].name} (end)` : next();
                joints.push({ name, parent: index, offset: [0, 0, 0], channels: [], first: channelCount });
                readBody(joints.length - 1);
            } else {
                throw new MotionError(`unexpected ${word}`);
            }
        }
    };
    expect('ROOT');
    joints.push({ name: next(), parent: -1, offset: [0, 0, 0], channels: [], first: 0 });
    readBody(0);

    expect('MOTION');
    expect('FRAMES:');
    const declared = number();
    expect('FRAME');
    expect('TIME:');
    const frameTime = number();
    if (channelCount === 0) throw new MotionError('no channels');
    const frames = boundedCount(declared, Math.floor((tokens.length - at) / channelCount), Math.min(MAX_FRAMES, Math.floor(MAX_VALUES / channelCount)));
    if (frames < 1) throw new MotionError('no frames');
    const values = new Float32Array(frames * channelCount);
    for (let i = 0; i < values.length; i++) values[i] = Number(tokens[at + i]);
    const truncated = frames < declared;

    const world: Mat3[] = joints.map(() => IDENTITY);
    const lines = new Uint32Array(joints.filter((j) => j.parent >= 0).length * 2);
    let l = 0;
    joints.forEach((joint, i) => {
        if (joint.parent >= 0) { lines[l++] = joint.parent; lines[l++] = i; }
    });

    const fill = (frame: number, out: Float32Array) => {
        const base = Math.min(Math.max(frame, 0), frames - 1) * channelCount;
        for (let i = 0; i < joints.length; i++) {
            const joint = joints[i];
            let tx = joint.offset[0], ty = joint.offset[1], tz = joint.offset[2];
            let rot: Mat3 = IDENTITY;
            joint.channels.forEach((channel, k) => {
                const value = values[base + joint.first + k];
                const position = POSITION_CHANNEL.exec(channel);
                if (position) {
                    if (position[1].toLowerCase() === 'x') tx += value;
                    else if (position[1].toLowerCase() === 'y') ty += value;
                    else tz += value;
                    return;
                }
                const turn = ROTATION_CHANNEL.exec(channel);
                if (turn) rot = mat3Mul(rot, rotation(turn[1].toLowerCase() as 'x' | 'y' | 'z', (value * Math.PI) / 180));
            });
            if (joint.parent < 0) {
                out[0] = tx; out[1] = ty; out[2] = tz;
                world[i] = rot;
            } else {
                const p = joint.parent * 3;
                const shift = [0, 0, 0];
                mat3Apply(world[joint.parent], tx, ty, tz, shift, 0);
                out[i * 3] = out[p] + shift[0];
                out[i * 3 + 1] = out[p + 1] + shift[1];
                out[i * 3 + 2] = out[p + 2] + shift[2];
                world[i] = mat3Mul(world[joint.parent], rot);
            }
        }
    };

    const fps = frameTime > 0 ? 1 / frameTime : 30;
    return {
        format: 'BVH',
        up: 'y',
        frames,
        fps,
        pointCount: joints.length,
        lines,
        fill,
        info: [
            ['joints', String(joints.filter((j) => j.channels.length > 0 || j.parent < 0).length)],
            ['root', joints[0].name],
            ['frames', String(frames)],
            ['rate', `${fps.toFixed(2)} fps`],
            ['duration', formatSeconds(frames / fps)],
        ],
        notes: truncated ? ['truncated'] : [],
    };
}
