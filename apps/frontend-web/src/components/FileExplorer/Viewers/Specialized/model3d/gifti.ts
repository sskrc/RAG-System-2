import * as THREE from 'three';
import { decompressSync } from 'fflate';
import { MAX_POINTS, plainMesh, standardMaterial, type Model3dResult } from './build';
import { createScalarSet, type ColorTarget } from './scalars';

// GIFTI .gii: surface meshes of the brain. POINTSET and TRIANGLE give the
// shape; every other array with one value per vertex is a scalar to colour by.

const TYPES: Record<string, { size: number; read: (v: DataView, at: number, le: boolean) => number }> = {
    NIFTI_TYPE_UINT8: { size: 1, read: (v, a) => v.getUint8(a) },
    NIFTI_TYPE_INT8: { size: 1, read: (v, a) => v.getInt8(a) },
    NIFTI_TYPE_UINT16: { size: 2, read: (v, a, le) => v.getUint16(a, le) },
    NIFTI_TYPE_INT16: { size: 2, read: (v, a, le) => v.getInt16(a, le) },
    NIFTI_TYPE_UINT32: { size: 4, read: (v, a, le) => v.getUint32(a, le) },
    NIFTI_TYPE_INT32: { size: 4, read: (v, a, le) => v.getInt32(a, le) },
    NIFTI_TYPE_FLOAT32: { size: 4, read: (v, a, le) => v.getFloat32(a, le) },
    NIFTI_TYPE_FLOAT64: { size: 8, read: (v, a, le) => v.getFloat64(a, le) },
    NIFTI_TYPE_INT64: { size: 8, read: (v, a, le) => Number(v.getBigInt64(a, le)) },
    NIFTI_TYPE_UINT64: { size: 8, read: (v, a, le) => Number(v.getBigUint64(a, le)) },
};

interface Gii {
    intent: string;
    name: string;
    dims: number[];
    values: Float64Array;
}

function decodeArray(el: Element): Gii {
    const intent = el.getAttribute('Intent') ?? '';
    const type = TYPES[el.getAttribute('DataType') ?? ''];
    if (!type) throw new Error(`Unsupported GIFTI data type ${el.getAttribute('DataType')}`);
    const nDims = Number(el.getAttribute('Dimensionality') ?? '1');
    const dims: number[] = [];
    for (let d = 0; d < nDims; d++) dims.push(Number(el.getAttribute(`Dim${d}`) ?? '1'));
    const count = dims.reduce((a, b) => a * b, 1);
    if (!(count >= 0 && count <= MAX_POINTS * 3)) throw new Error('GIFTI array too large');
    // the current names, and the older GIFTI_ENCODING_* / GIFTI_ENDIAN_* spellings
    const encoding = (el.getAttribute('Encoding') ?? 'ASCII').replace('GIFTI_ENCODING_B64BIN', 'Base64Binary').replace('GIFTI_ENCODING_B64GZ', 'GZipBase64Binary').replace('GIFTI_ENCODING_ASCII', 'ASCII');
    const little = !/BigEndian|ENDIAN_BIG/.test(el.getAttribute('Endian') ?? '');
    const data = Array.from(el.children).find((c) => c.localName === 'Data')?.textContent ?? '';
    let values: Float64Array;
    if (encoding === 'ASCII') {
        const parts = data.trim().split(/\s+/);
        values = Float64Array.from(parts.slice(0, count), Number);
    } else if (encoding === 'Base64Binary' || encoding === 'GZipBase64Binary') {
        const bin = atob(data.replace(/\s+/g, ''));
        let bytes: Uint8Array = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        if (encoding === 'GZipBase64Binary') bytes = decompressSync(bytes, { out: new Uint8Array(count * type.size) });
        const n = Math.min(count, Math.floor(bytes.length / type.size));
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        values = new Float64Array(n);
        for (let i = 0; i < n; i++) values[i] = type.read(view, i * type.size, little);
    } else {
        throw new Error(`GIFTI encoding ${encoding} is not read (the data is in another file)`);
    }
    // column-major data lists the first column first: bring it to rows
    if (el.getAttribute('ArrayIndexingOrder') === 'ColumnMajorOrder' && dims.length === 2) {
        const [rows, cols] = dims;
        const rowMajor = new Float64Array(values.length);
        for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) rowMajor[r * cols + c] = values[c * rows + r];
        values = rowMajor;
    }
    let name = '';
    const meta = Array.from(el.getElementsByTagName('MD'));
    for (const md of meta) {
        const key = md.getElementsByTagName('Name')[0]?.textContent?.trim();
        if (key === 'Name' || key === 'name') name = md.getElementsByTagName('Value')[0]?.textContent?.trim() ?? '';
    }
    return { intent, name, dims, values };
}

export function parseGifti(buffer: ArrayBuffer): Model3dResult {
    const text = new TextDecoder('utf-8').decode(buffer);
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length > 0 || doc.documentElement.localName !== 'GIFTI') throw new Error('Not a GIFTI file');
    const arrays = Array.from(doc.getElementsByTagName('DataArray'));
    let pos: Gii | null = null;
    let tri: Gii | null = null;
    const others: Gii[] = [];
    for (const el of arrays) {
        const intent = el.getAttribute('Intent') ?? '';
        if (intent === 'NIFTI_INTENT_POINTSET' && !pos) pos = decodeArray(el);
        else if (intent === 'NIFTI_INTENT_TRIANGLE' && !tri) tri = decodeArray(el);
        else others.push(decodeArray(el));
    }
    if (!pos) throw new Error(`No surface in this file (no NIFTI_INTENT_POINTSET array; it holds ${others.length} data array${others.length === 1 ? '' : 's'} for a surface kept in another file)`);
    const n = Math.floor(pos.values.length / 3);
    const positions = Float32Array.from(pos.values.subarray(0, n * 3));
    let object: THREE.Mesh | THREE.Points;
    if (tri) {
        const ids: number[] = [];
        for (let i = 0; i + 2 < tri.values.length; i += 3) {
            const a = tri.values[i], b = tri.values[i + 1], c = tri.values[i + 2];
            if (a < n && b < n && c < n) ids.push(a, b, c);
        }
        object = plainMesh(positions, ids, standardMaterial(undefined, { flatShading: false }));
    } else {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        object = new THREE.Points(geometry, new THREE.PointsMaterial({ size: 0.02 }));
    }
    const values = new Map<string, Float32Array>();
    others.forEach((a, i) => {
        const per = a.dims[0] === n && a.dims.length <= 2 ? (a.dims[1] ?? 1) : 0;
        if (per === 0 || a.values.length < n) return;
        const out = new Float32Array(n);
        for (let v = 0; v < n; v++) out[v] = per === 1 ? a.values[v] : Math.hypot(...Array.from(a.values.subarray(v * per, v * per + per)));
        const base = a.name || a.intent.replace('NIFTI_INTENT_', '').toLowerCase() || `array ${i + 1}`;
        let key = base;
        for (let k = 2; values.has(key); k++) key = `${base} ${k}`;
        values.set(key, out);
    });
    const targets: ColorTarget[] = [{ object, values }];
    const scalars = createScalarSet(targets, values.keys().next().value ?? '');
    return { object, scalars: scalars ?? undefined };
}
