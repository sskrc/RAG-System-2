import * as THREE from 'three';
import { standardMaterial, zUpToYUp, type Model3dResult } from './build';
import { parseB3d } from './b3d';
import { loadCaeMesh } from './caeMesh';
import { parseDirectX } from './directx';
import { parseGifti } from './gifti';
import { loadFreesurfer, SURFACE_EXTENSIONS } from './freesurfer';
import { parseGmsh } from './gmsh';
import { parseIqm } from './iqm';
import { parseMd3 } from './md3';
import { parseMd5Mesh } from './md5';
import { parseMd5Anim } from './md5anim';
import { parseMqo } from './mqo';
import { parseMs3d } from './ms3d';
import { parseOff, parseSmf } from './off';
import { parseVtk, type VtkContext } from './vtk';

// The readers `ThreeDPreview` calls for the formats three.js has no loader for
// (and the few it has that are used a little differently): the buffer in, a
// scene object out.

const asText = (buffer: ArrayBuffer): string => new TextDecoder('utf-8').decode(buffer);

export interface Model3dContext extends VtkContext {
    /** The file's own name (readers that find their neighbours by it). */
    filename: string;
}

export async function loadModel3d(ext: string, buffer: ArrayBuffer, ctx: Model3dContext): Promise<Model3dResult> {
    if (ext === 'annot' || ext === 'curv' || (SURFACE_EXTENSIONS as readonly string[]).includes(ext)) {
        return loadFreesurfer(ext, buffer, ctx.filename, ctx.readSibling);
    }
    switch (ext) {
        case 'mqo': return { object: parseMqo(buffer, false) };
        case 'mqoz': return { object: parseMqo(buffer, true) };
        case 'x': return { object: parseDirectX(buffer) };
        case 'md2': {
            const { MD2Loader } = await import('three/examples/jsm/loaders/MD2Loader.js');
            const geometry = new MD2Loader().parse(buffer) as THREE.BufferGeometry | undefined;
            if (!geometry) throw new Error('Not a readable MD2 file');
            const mesh = new THREE.Mesh(geometry, standardMaterial(undefined, { flatShading: false }));
            zUpToYUp(mesh);
            // the clips run on the mesh itself; the first is the idle loop
            const clips = (geometry as THREE.BufferGeometry & { animations?: THREE.AnimationClip[] }).animations ?? [];
            return { object: mesh, animations: clips.slice(0, 1) };
        }
        case 'md3': return { object: parseMd3(buffer) };
        case 'md5mesh': return { object: parseMd5Mesh(asText(buffer)) };
        case 'md5anim': return parseMd5Anim(asText(buffer));
        case 'iqm': return { object: parseIqm(buffer) };
        case 'b3d': return { object: parseB3d(buffer) };
        case 'ms3d': return { object: parseMs3d(buffer) };
        case 'off': return { object: parseOff(asText(buffer)) };
        case 'smf': return { object: parseSmf(asText(buffer)) };
        case 'msh': return { object: parseGmsh(buffer) };
        case 'amf': {
            const { AMFLoader } = await import('three/examples/jsm/loaders/AMFLoader.js');
            const group = new AMFLoader().parse(buffer);
            if (group.children.length === 0) throw new Error('No objects in the AMF file');
            zUpToYUp(group);
            return { object: group };
        }
        case 'vtu': case 'vtp': case 'vti': case 'vtr': case 'vts': case 'vtm': case 'pvd':
            return parseVtk(buffer, ctx);
        case 'gii': return parseGifti(buffer);
        case 'cas': case 'unv': case 'inp': case 'bdf': return loadCaeMesh(ext, buffer);
        default: throw new Error(`Unsupported format: .${ext}`);
    }
}
