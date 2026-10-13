/**
 * Refuses an FBX that names a node after something every object already has
 * (`__proto__`, `constructor`, `toString`, ...), before three's FBXLoader reads
 * it (SE-46).
 *
 * FBXLoader builds its tree with names the file chooses and treats a name the
 * parent already "has" as an existing child: `nodeName in currentNode` (text),
 * `node[subNode.name] === undefined` (binary), then
 * `currentNode[nodeName][id] = node`. For `__proto__` that "child" is
 * Object.prototype, so the file writes a key of its choosing into every object
 * of the page until the tab is reloaded. The parse builds Object3D with
 * textures, which a worker cannot do (no DOM to decode images in), so the tree
 * cannot be parsed apart from the model; the names are looked for in the bytes
 * the loader will read instead. USD(A) has no such step: its parsers run in a
 * worker (usdImport.ts).
 *
 * The test is a superset of what the loader would take as a node name, so it
 * cannot be walked around, and it looks only where a node name sits, so a
 * model called "Model::prototype" still opens:
 * - binary: a node name is a length byte and then the name, cut at the first
 *   NUL (BinaryReader.getString), after a BOM the decoder drops;
 * - text: a node or property name is the `\w+` before a `:` that starts a line
 *   (TextParser.parse), and the text is decoded the way the loader decodes it.
 */

/**
 * Every name Object.prototype gives an object, and `prototype`. A fixed list:
 * Object.prototype is the thing under attack, so it is not read at run time.
 */
export const RESERVED_NODE_NAMES: readonly string[] = [
    '__proto__',
    'constructor',
    'prototype',
    'toString',
    'toLocaleString',
    'valueOf',
    'hasOwnProperty',
    'isPrototypeOf',
    'propertyIsEnumerable',
    '__defineGetter__',
    '__defineSetter__',
    '__lookupGetter__',
    '__lookupSetter__',
];

const BINARY_MAGIC = 'Kaydara FBX Binary  \0';

/** The loader's own test for a binary FBX (FBXLoader.js isFbxFormatBinary). */
const isBinaryFbx = (bytes: Uint8Array): boolean => {
    if (bytes.length < BINARY_MAGIC.length) return false;
    for (let index = 0; index < BINARY_MAGIC.length; index += 1) {
        if (bytes[index] !== BINARY_MAGIC.charCodeAt(index)) return false;
    }
    return true;
};

const NAME_BYTES = RESERVED_NODE_NAMES.map((name) => Uint8Array.from(name, (ch) => ch.charCodeAt(0)));
const SHORTEST_NAME = Math.min(...NAME_BYTES.map((name) => name.length));

const matchesAt = (bytes: Uint8Array, at: number, name: Uint8Array): boolean => {
    if (at + name.length > bytes.length) return false;
    for (let index = 0; index < name.length; index += 1) {
        if (bytes[at + index] !== name[index]) return false;
    }
    return true;
};

/** The bytes a name can start with, so a scan skips almost every position at once. */
const STARTS = new Uint8Array(256);
for (const name of NAME_BYTES) STARTS[name[0]] = 1;
STARTS[0xef] = 1; // the BOM the decoder drops

/** The reserved name that the length byte at `at` gives a binary FBX node, or null. */
const reservedNameAt = (bytes: Uint8Array, at: number): string | null => {
    const length = bytes[at];
    const end = at + 1 + length;
    const bom = bytes[at + 1] === 0xef && bytes[at + 2] === 0xbb && bytes[at + 3] === 0xbf;
    for (let which = 0; which < NAME_BYTES.length; which += 1) {
        const name = NAME_BYTES[which];
        // The decoder drops a leading BOM, so a name may start after one.
        for (const start of bom ? [at + 1, at + 4] : [at + 1]) {
            if (!matchesAt(bytes, start, name)) continue;
            const after = start + name.length;
            // getString cuts the name at the first NUL, or takes all `length` bytes.
            if (after === end || (after < end && bytes[after] === 0)) return RESERVED_NODE_NAMES[which];
        }
    }
    return null;
};

/** The reserved name a binary FBX gives a node, or null. */
const reservedBinaryName = (bytes: Uint8Array): string | null => {
    for (let at = 0; at + 1 < bytes.length; at += 1) {
        if (bytes[at] < SHORTEST_NAME || !STARTS[bytes[at + 1]]) continue;
        const found = reservedNameAt(bytes, at);
        if (found !== null) return found;
    }
    return null;
};

const TEXT_NAME_AT_LINE_START = new RegExp(
    `^[ \\t]*(${RESERVED_NODE_NAMES.join('|')})[ \\t]*:`,
    'm',
);

/**
 * Throws when the FBX names a node (or a property) after a reserved name.
 * Call it with the bytes that are about to go to `FBXLoader.parse`.
 */
export function assertNoReservedFbxNames(buffer: ArrayBuffer): void {
    const bytes = new Uint8Array(buffer);
    const name = isBinaryFbx(bytes)
        ? reservedBinaryName(bytes)
        : (TEXT_NAME_AT_LINE_START.exec(new TextDecoder().decode(bytes))?.[1] ?? null);
    if (name !== null) {
        throw new Error(`This FBX names a node "${name}", which is not accepted: it would write into the page's own objects.`);
    }
}
