import { zipSync } from 'three/examples/jsm/libs/fflate.module.js';

// Files that name `__proto__` where the 3D parsers write with the file's names (SE-46).

export const ascii = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer as ArrayBuffer;

export const MARKERS = ['se46FbxMarker', 'se46UsdMarker', '12345'];
export const planted = () => MARKERS.filter((name) => Object.prototype.hasOwnProperty.call(Object.prototype, name));

/** An ASCII FBX whose Objects node has a child named `__proto__` with the id `se46FbxMarker`. */
export const craftedAsciiFbx = (): ArrayBuffer => ascii([
    '; FBX 7.4.0 project file',
    'FBXHeaderExtension:  {',
    '\tFBXVersion: 7400',
    '}',
    'Objects:  {',
    '\t__proto__: se46FbxMarker, "Model::a", "Mesh" {',
    '\t}',
    '}',
    '',
].join('\n'));

/** A binary FBX (version 7400) whose Objects node has a child named `__proto__` with the id 12345. */
export const craftedBinaryFbx = (): ArrayBuffer => {
    const bytes = new Uint8Array(230);
    const view = new DataView(bytes.buffer);
    bytes.set(new TextEncoder().encode('Kaydara FBX Binary  \0'), 0);
    bytes[21] = 0x1a;
    bytes[22] = 0x00;
    view.setUint32(23, 7400, true);
    const name = (at: number, text: string) => { bytes[at] = text.length; bytes.set(new TextEncoder().encode(text), at + 1); };
    // Objects: endOffset, numProperties, propertyListLen, name
    view.setUint32(27, 79, true);
    view.setUint32(31, 0, true);
    view.setUint32(35, 0, true);
    name(39, 'Objects');
    // __proto__: two int32 properties (12345, 0), so it is not a single property
    view.setUint32(47, 79, true);
    view.setUint32(51, 2, true);
    view.setUint32(55, 10, true);
    name(59, '__proto__');
    bytes[69] = 'I'.charCodeAt(0);
    view.setInt32(70, 12345, true);
    bytes[74] = 'I'.charCodeAt(0);
    view.setInt32(75, 0, true);
    return bytes.buffer;
};

/** A USDA whose line `__proto__` is followed by a group, so the group's lines are written to the object the name resolves to. */
export const craftedUsda = (): string => ['#usda 1.0', '__proto__', '{', '    se46UsdMarker = "x"', '}', ''].join('\n');

export const craftedUsdz = (): ArrayBuffer => {
    const zipped = zipSync({ 'model.usda': new TextEncoder().encode(craftedUsda()) }, { level: 0 });
    return zipped.buffer.slice(zipped.byteOffset, zipped.byteOffset + zipped.byteLength) as ArrayBuffer;
};


/** A valid USDA with one triangle, so that what the parsers build can be compared. */
export const triangleUsda = (): string => [
    '#usda 1.0',
    '(',
    '    defaultPrim = "Root"',
    '    upAxis = "Z"',
    ')',
    '',
    'def Xform "Root"',
    '{',
    '    double3 xformOp:translate = (1, 2, 3)',
    '    uniform token[] xformOpOrder = ["xformOp:translate"]',
    '',
    '    def Mesh "Tri"',
    '    {',
    '        int[] faceVertexCounts = [3]',
    '        int[] faceVertexIndices = [0, 1, 2]',
    '        point3f[] points = [(0, 0, 0), (1, 0, 0), (0, 1, 0)]',
    '    }',
    '}',
    '',
].join('\n');

export const triangleUsdz = (): ArrayBuffer => {
    const zipped = zipSync({ 'model.usda': new TextEncoder().encode(triangleUsda()) }, { level: 0 });
    return zipped.buffer.slice(zipped.byteOffset, zipped.byteOffset + zipped.byteLength) as ArrayBuffer;
};
