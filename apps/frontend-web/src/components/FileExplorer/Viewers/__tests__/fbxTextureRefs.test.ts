import { describe, expect, it } from 'vitest';
import { fbxReferenceRemap, fbxRelativeTexturePaths } from '../Specialized/fbxTextureRefs';

/** One `RelativeFilename` node as a binary FBX writes it. */
const binaryNode = (value: string) => {
    const name = 'RelativeFilename';
    const text = new TextEncoder().encode(value);
    const bytes = new Uint8Array(1 + name.length + 1 + 4 + text.length);
    let at = 0;
    bytes[at] = name.length; // NameLen
    at += 1;
    for (const char of name) bytes[at++] = char.charCodeAt(0);
    bytes[at++] = 'S'.charCodeAt(0);
    new DataView(bytes.buffer).setUint32(at, text.length, true);
    at += 4;
    bytes.set(text, at);
    return bytes;
};

const binaryFbx = (...values: string[]) => {
    const head = new TextEncoder().encode('Kaydara FBX Binary  \0\u001a\0');
    const nodes = values.map(binaryNode);
    const total = head.length + nodes.reduce((sum, node) => sum + node.length, 0);
    const bytes = new Uint8Array(total);
    bytes.set(head, 0);
    let at = head.length;
    for (const node of nodes) {
        bytes.set(node, at);
        at += node.length;
    }
    return bytes.buffer;
};

const asciiFbx = (body: string) =>
    new TextEncoder().encode(`; FBX 7.4.0 project file\n${body}`).buffer as ArrayBuffer;

describe('fbxRelativeTexturePaths', () => {
    it('reads the folder a binary FBX records for each texture', () => {
        const map = fbxRelativeTexturePaths(
            binaryFbx('texture\\miku unity hair.png', 'texture\\miku_body_unity.png')
        );
        expect(map.get('miku unity hair.png')).toBe('texture/miku unity hair.png');
        expect(map.get('miku_body_unity.png')).toBe('texture/miku_body_unity.png');
    });

    it('reads an ASCII FBX too, escaped separators and all', () => {
        const map = fbxRelativeTexturePaths(
            asciiFbx('Video: 1, "Video::body", "Clip" {\n  RelativeFilename: "tex\\body.png"\n}')
        );
        expect(map.get('body.png')).toBe('tex/body.png');

        const escaped = fbxRelativeTexturePaths(
            asciiFbx('  RelativeFilename: "tex\\\\body.png"')
        );
        expect(escaped.get('body.png')).toBe('tex/body.png');
    });

    it('skips references that carry no folder', () => {
        expect(fbxRelativeTexturePaths(binaryFbx('body.png')).size).toBe(0);
    });

    it('drops a basename that two folders claim, rather than guessing', () => {
        const map = fbxRelativeTexturePaths(binaryFbx('tex/body.png', 'UV/body.png'));
        expect(map.has('body.png')).toBe(false);
    });

    it('keeps one entry when the same path is recorded twice', () => {
        const map = fbxRelativeTexturePaths(binaryFbx('tex/body.png', 'tex/body.png'));
        expect(map.get('body.png')).toBe('tex/body.png');
    });

    it('returns nothing for bytes that are not an FBX', () => {
        const bytes = new TextEncoder().encode('not an fbx').buffer as ArrayBuffer;
        expect(fbxRelativeTexturePaths(bytes).size).toBe(0);
    });
});

describe('fbxReferenceRemap', () => {
    const remap = fbxReferenceRemap(new Map([['body.png', 'texture/body.png']]));

    it('gives a flattened reference its folder back', () => {
        expect(remap('body.png')).toBe('texture/body.png');
        expect(remap('BODY.PNG')).toBe('texture/body.png');
    });

    it('leaves a reference that still has a folder alone', () => {
        expect(remap('other/body.png')).toBeNull();
    });

    it('leaves an unknown name alone', () => {
        expect(remap('missing.png')).toBeNull();
    });
});
