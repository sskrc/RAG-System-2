import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { afterEach, describe, expect, it } from 'vitest';
import { assertNoReservedFbxNames, RESERVED_NODE_NAMES } from '../fbxReservedNames';
import { ascii, craftedAsciiFbx, craftedBinaryFbx, planted } from './threeCrafted';

// SE-46: the FBX names that would write into Object.prototype are refused
// before FBXLoader reads the file (fbxReservedNames.ts).

const withName = (name: string, bytesOf = (text: string) => new TextEncoder().encode(text)) => {
    // The crafted binary FBX with its node name replaced (the length byte and the name sit at 59).
    const source = new Uint8Array(craftedBinaryFbx());
    const nameBytes = bytesOf(name);
    const out = new Uint8Array(source.length + nameBytes.length);
    out.set(source.subarray(0, 59));
    out[59] = nameBytes.length;
    out.set(nameBytes, 60);
    // Keep the rest after the name where it was, whatever the name's length.
    out.set(source.subarray(69), 60 + nameBytes.length);
    return out.buffer;
};

const asciiWithNode = (name: string) => ascii([
    '; FBX 7.4.0 project file',
    'FBXHeaderExtension:  {',
    '\tFBXVersion: 7400',
    '}',
    'Objects:  {',
    `\t${name}: 1, "Model::a", "Mesh" {`,
    '\t}',
    '}',
    '',
].join('\n'));

describe('assertNoReservedFbxNames', () => {
    afterEach(() => {
        for (const name of planted()) delete (Object.prototype as unknown as Record<string, unknown>)[name];
    });

    it('refuses the crafted ASCII and binary files that write into Object.prototype', () => {
        expect(() => assertNoReservedFbxNames(craftedAsciiFbx())).toThrow(/__proto__/);
        expect(() => assertNoReservedFbxNames(craftedBinaryFbx())).toThrow(/__proto__/);
    });

    it.each(RESERVED_NODE_NAMES)('refuses a node named %s in both formats', (name) => {
        expect(() => assertNoReservedFbxNames(asciiWithNode(name))).toThrow(name);
        expect(() => assertNoReservedFbxNames(withName(name))).toThrow(name);
    });

    it('refuses a property of that name in an ASCII file, however it is indented', () => {
        const text = (line: string) => ascii(`; FBX 7.4.0 project file\nFBXVersion: 7400\nObjects:  {\n${line}\n}\n`);
        expect(() => assertNoReservedFbxNames(text('\t__proto__: "x"'))).toThrow();
        expect(() => assertNoReservedFbxNames(text('    constructor: 1'))).toThrow();
        expect(() => assertNoReservedFbxNames(text('\t\ttoString: 1, 2'))).toThrow();
    });

    it('refuses the binary name when it is padded with NUL, has a BOM, or the file uses CRLF', () => {
        // getString cuts at the first NUL and the decoder drops a BOM.
        expect(() => assertNoReservedFbxNames(withName('__proto__\0pad'))).toThrow();
        expect(() => assertNoReservedFbxNames(withName('﻿__proto__'))).toThrow();
        expect(() => assertNoReservedFbxNames(ascii(craftedText().replace(/\n/g, '\r\n')))).toThrow();
    });

    it('lets ordinary files through, including names that only contain a reserved word', () => {
        expect(() => assertNoReservedFbxNames(asciiWithNode('Model'))).not.toThrow();
        expect(() => assertNoReservedFbxNames(asciiWithNode('PrototypeModel'))).not.toThrow();
        expect(() => assertNoReservedFbxNames(withName('Model'))).not.toThrow();
        expect(() => assertNoReservedFbxNames(withName('prototypeX'))).not.toThrow();
        expect(() => assertNoReservedFbxNames(withName('myconstructor'))).not.toThrow();
        // A model called "prototype" is a value, not a node name.
        const named = ascii(craftedText().replace('__proto__: se46FbxMarker, "Model::a"', 'Model: 1, "Model::prototype"'));
        expect(() => assertNoReservedFbxNames(named)).not.toThrow();
        // A node name that is not at the start of a length byte is not a name.
        expect(() => assertNoReservedFbxNames(new Uint8Array([...new TextEncoder().encode('Kaydara FBX Binary  \0'), 0x1a, 0, ...new TextEncoder().encode('xx__proto__xx')]).buffer)).not.toThrow();
    });

    it('is the check that keeps the loader from writing: what it lets through does not write', () => {
        for (const crafted of [craftedAsciiFbx(), craftedBinaryFbx()]) {
            expect(() => assertNoReservedFbxNames(crafted)).toThrow();
        }
        try { new FBXLoader().parse(asciiWithNode('Model'), '/'); } catch { /* not a model */ }
        expect(planted()).toEqual([]);
    });
});

function craftedText() {
    return new TextDecoder().decode(craftedAsciiFbx());
}
