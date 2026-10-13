import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { USDLoader } from 'three/examples/jsm/loaders/USDLoader.js';
import { afterEach, describe, expect, it } from 'vitest';
import { ascii, craftedAsciiFbx, craftedBinaryFbx, craftedUsda, craftedUsdz, planted } from './threeCrafted';

// SE-46: three@0.183's FBXLoader and USD parsers write with names the file
// chooses, so a file that names `__proto__` writes into Object.prototype of the
// realm that parses it. These are the files, parsed the way ThreeDPreview
// parsed them (FBXLoader.parse(ArrayBuffer, base), USDLoader.parse(ArrayBuffer)),
// and a check that ThreeDPreview no longer parses them on the page as they are.

const here = (name: string) => fileURLToPath(new URL(`../${name}`, import.meta.url));
const read = (name: string) => readFileSync(here(name), 'utf8');

describe('the crafted 3D files', () => {
    afterEach(() => {
        for (const name of planted()) delete (Object.prototype as unknown as Record<string, unknown>)[name];
    });

    const parseFbx = (buffer: ArrayBuffer) => {
        // The tree is parsed before anything that can fail, and the write is already done by then.
        try { new FBXLoader().parse(buffer, '/'); } catch { /* the rest of the file is not a model */ }
    };

    it('write into Object.prototype of the realm that parses them (three 0.183.2)', () => {
        expect(planted()).toEqual([]);
        parseFbx(craftedAsciiFbx());
        expect(planted()).toEqual(['se46FbxMarker']);
        delete (Object.prototype as unknown as Record<string, unknown>).se46FbxMarker;

        parseFbx(craftedBinaryFbx());
        expect(planted()).toEqual(['12345']);
        delete (Object.prototype as unknown as Record<string, unknown>)['12345'];

        new USDLoader().parse(ascii(craftedUsda()));
        expect(planted()).toEqual(['se46UsdMarker']);
        delete (Object.prototype as unknown as Record<string, unknown>).se46UsdMarker;

        new USDLoader().parse(craftedUsdz());
        expect(planted()).toEqual(['se46UsdMarker']);
    });
});

describe('ThreeDPreview', () => {
    it('does not run the USD parsers on the page', () => {
        const preview = read('ThreeDPreview.tsx');
        expect(preview).not.toMatch(/USDZLoader|USDLoader|USDAParser|USDCParser/);
        expect(preview).toContain("from './usdImport'");
    });

    it('looks for reserved names in an FBX before the loader reads it', () => {
        const preview = read('ThreeDPreview.tsx');
        const guard = preview.indexOf('assertNoReservedFbxNames(buffer)');
        const parse = preview.indexOf('loader.parse(buffer, ASSET_REFERENCE_BASE)');
        expect(guard).toBeGreaterThan(-1);
        expect(parse).toBeGreaterThan(guard);
        expect(preview).toContain("from './fbxReservedNames'");
    });
});
