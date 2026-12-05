import * as THREE from 'three';
import { MAX_TRIANGLES } from '../model3d/build';
import { DccError, emptyDoc, type DccDoc, type TreeNode } from './types';

// LightWave: `.lwo` objects through three's LWOLoader (LWO2 and LWO3; the
// textures are not fetched), `.lws` scenes as text: the objects, nulls,
// lights and cameras and the frame range.

/** A 1x1 transparent GIF: every texture the loader asks for resolves to this instead of a request. */
const BLANK_IMAGE = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

export async function parseLwo(buffer: ArrayBuffer): Promise<DccDoc> {
    const head = new Uint8Array(buffer, 0, Math.min(12, buffer.byteLength));
    const form = String.fromCharCode(...head.subarray(0, 4));
    const kind = String.fromCharCode(...head.subarray(8, 12));
    if (form !== 'FORM' || !kind.startsWith('LWO')) throw new DccError('Not a LightWave object');
    if (kind === 'LWOB') throw new DccError('LWO1 (LWOB) objects are not supported');
    const { LWOLoader } = await import('three/examples/jsm/loaders/LWOLoader.js');
    const manager = new THREE.LoadingManager();
    manager.setURLModifier(() => BLANK_IMAGE);
    const result = new LWOLoader(manager).parse(buffer, '', '');
    const doc = emptyDoc('LightWave');
    doc.fields.push({ key: 'version', value: kind });
    const group = new THREE.Group();
    let triangles = 0;
    let points = 0;
    const rows: TreeNode[] = [];
    for (const mesh of result.meshes) {
        const geometry = (mesh as THREE.Mesh).geometry;
        const position = geometry?.getAttribute('position');
        if (!position) continue;
        const faces = geometry.index ? geometry.index.count / 3 : position.count / 3;
        triangles += faces;
        points += position.count;
        group.add(mesh);
        rows.push({ label: mesh.name || '-', detail: `${position.count} / ${Math.round(faces)}` });
    }
    if (group.children.length === 0) throw new DccError('The object has no geometry');
    if (triangles > MAX_TRIANGLES) throw new DccError('The object is too large to draw');
    doc.fields.push({ key: 'layers', value: String(result.meshes.length) });
    doc.fields.push({ key: 'materials', value: String(result.materials.length) });
    doc.fields.push({ key: 'points', value: points.toLocaleString() });
    doc.fields.push({ key: 'triangles', value: Math.round(triangles).toLocaleString() });
    doc.tree = { title: 'lightwaveLayers', nodes: rows };
    doc.scene = group;
    if (result.materials.some((m) => (m as THREE.MeshStandardMaterial).map)) doc.notes.push({ key: 'texturesNotLoaded' });
    return doc;
}

const baseName = (path: string): string => (path.replace(/\\/g, '/').split('/').pop() ?? path).replace(/^[0-9A-Fa-f]{8} /, '');

export function parseLws(bytes: Uint8Array): DccDoc {
    const text = new TextDecoder('utf-8').decode(bytes).replace(/\r\n?/g, '\n');
    const lines = text.split('\n');
    if (lines[0]?.trim() !== 'LWSC' && lines[0]?.trim() !== 'LWS2') throw new DccError('Not a LightWave scene');
    const doc = emptyDoc('LightWave scene');
    doc.fields.push({ key: 'version', value: lines[1]?.trim() ?? '' });
    const objects: TreeNode[] = [];
    const nulls: TreeNode[] = [];
    const lights: TreeNode[] = [];
    const cameras: TreeNode[] = [];
    for (let i = 2; i < lines.length; i++) {
        const line = lines[i];
        let m: RegExpExecArray | null;
        if ((m = /^FirstFrame (\S+)/.exec(line))) doc.fields.push({ key: 'firstFrame', value: m[1] });
        else if ((m = /^LastFrame (\S+)/.exec(line))) doc.fields.push({ key: 'lastFrame', value: m[1] });
        else if ((m = /^FramesPerSecond (\S+)/.exec(line))) doc.fields.push({ key: 'fps', value: m[1] });
        else if ((m = /^LoadObjectLayer \S+ (.+)/.exec(line)) || (m = /^LoadObject (.+)/.exec(line))) objects.push({ label: baseName(m[1]), detail: m[1] });
        else if ((m = /^AddNullObject \S+ (.*)/.exec(line)) || (m = /^AddNullObject (.*)/.exec(line))) nulls.push({ label: m[1] });
        else if (/^AddLight /.test(line)) lights.push({ label: '-' });
        else if (/^AddCamera /.test(line)) cameras.push({ label: '-' });
        else if ((m = /^LightName (.*)/.exec(line)) && lights.length > 0) lights[lights.length - 1].label = m[1];
        else if ((m = /^CameraName (.*)/.exec(line)) && cameras.length > 0) cameras[cameras.length - 1].label = m[1];
    }
    const groups: [string, TreeNode[]][] = [['objects', objects], ['nulls', nulls], ['lights', lights], ['cameras', cameras]];
    for (const [key, list] of groups) doc.fields.push({ key, value: String(list.length) });
    doc.tree = {
        title: 'lightwaveItems',
        nodes: groups.filter(([, list]) => list.length > 0).map(([label, children]) => ({ label, detail: String(children.length), children })),
    };
    doc.text = text;
    return doc;
}
