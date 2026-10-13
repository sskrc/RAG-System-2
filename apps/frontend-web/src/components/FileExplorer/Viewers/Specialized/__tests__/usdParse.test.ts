import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import ts from 'typescript';
import { DefaultLoadingManager, type Object3D } from 'three';
import { zipSync } from 'three/examples/jsm/libs/fflate.module.js';
import { USDLoader } from 'three/examples/jsm/loaders/USDLoader.js';
import { USDComposer } from 'three/examples/jsm/loaders/usd/USDComposer.js';
import { afterEach, describe, expect, it } from 'vitest';
import { parseUsdData, type UsdDocumentData } from '../usdParse';
import { ascii, craftedUsda, craftedUsdz, planted, triangleUsda, triangleUsdz } from './threeCrafted';

// SE-46: the USD parsers run in a worker and the page composes the scene from
// the layers it gets back (usdImport.ts). The scene has to come out the same
// as USDLoader.parse's, and a file that names `__proto__` has to write into
// the worker's realm only.

const compose = (buffer: ArrayBuffer): Object3D => {
    const { data, assets, basePath } = parseUsdData(buffer);
    return new USDComposer(DefaultLoadingManager).compose(data, assets, {}, basePath);
};

/** What a scene is made of, in a form that two scenes can be compared by. */
const describeScene = (root: Object3D) => {
    const rows: unknown[] = [];
    root.traverse((object) => {
        const geometry = (object as Object3D & { geometry?: { attributes: { position?: { count: number } } } }).geometry;
        rows.push({
            type: object.type,
            name: object.name,
            position: object.position.toArray(),
            rotation: [object.rotation.x, object.rotation.y, object.rotation.z],
            vertices: geometry?.attributes.position?.count ?? null,
        });
    });
    return rows;
};

describe('parseUsdData', () => {
    afterEach(() => {
        for (const name of planted()) delete (Object.prototype as unknown as Record<string, unknown>)[name];
    });

    it('followed by the composer builds the scene that USDLoader.parse builds', () => {
        for (const buffer of [ascii(triangleUsda()), triangleUsdz()]) {
            const expected = new USDLoader().parse(buffer);
            const actual = compose(buffer);
            expect(describeScene(actual)).toEqual(describeScene(expected));
        }
        // A real scene, not an empty group.
        const scene = describeScene(compose(ascii(triangleUsda())));
        expect(scene).toContainEqual(expect.objectContaining({ type: 'Mesh', name: 'Tri', vertices: 3 }));
    });

    it('gives the root layer and the base path of a package whose root layer is in a folder', () => {
        const zipped = zipSync({ 'scene/model.usda': new TextEncoder().encode(triangleUsda()), 'scene/tex.png': new Uint8Array([1, 2, 3]) }, { level: 0 });
        const buffer = zipped.buffer.slice(zipped.byteOffset, zipped.byteOffset + zipped.byteLength) as ArrayBuffer;
        const { data, assets, basePath } = parseUsdData(buffer);
        expect(basePath).toBe('scene');
        expect(Object.keys(assets).sort()).toEqual(['scene/model.usda', 'scene/tex.png']);
        expect(data).toBe(assets['scene/model.usda']);
        expect(describeScene(compose(buffer))).toEqual(describeScene(new USDLoader().parse(buffer)));
    });

    it('refuses a package whose first entry is not a layer, as USDLoader does', () => {
        const zipped = ascii('PK\u0003\u0004 not a package');
        expect(() => new USDLoader().parse(zipped)).toThrow();
        expect(() => parseUsdData(zipped)).toThrow();
    });
});

describe('the crafted USD files', () => {
    afterEach(() => {
        for (const name of planted()) delete (Object.prototype as unknown as Record<string, unknown>)[name];
    });

    // usdParse.ts as the worker runs it: compiled, with its imports named by
    // file (a data: module has no node_modules to look in).
    const require = createRequire(import.meta.url);
    const source = readFileSync(fileURLToPath(new URL('../usdParse.ts', import.meta.url)), 'utf8');
    const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
    const imports = [
        'three/examples/jsm/libs/fflate.module.js',
        'three/examples/jsm/loaders/usd/USDAParser.js',
        'three/examples/jsm/loaders/usd/USDCParser.js',
    ];
    const rewritten = imports.reduce((text, name) => text.replace(`'${name}'`, JSON.stringify(pathToFileURL(require.resolve(name)).href)), compiled);
    const moduleUrl = JSON.stringify(`data:text/javascript;base64,${Buffer.from(rewritten).toString('base64')}`);

    const parseInWorker = async (buffer: ArrayBuffer) => {
        const worker = new Worker(`
            const { parentPort, workerData } = require('node:worker_threads');
            import(${moduleUrl}).then(({ parseUsdData }) => {
                const data = parseUsdData(workerData.buffer);
                const own = Object.getOwnPropertyNames(Object.prototype).filter((n) => n.startsWith('se46'));
                parentPort.postMessage({ data, own });
            }, (error) => parentPort.postMessage({ error: String(error) }));
        `, { eval: true, workerData: { buffer } });
        const message = await new Promise<{ data?: UsdDocumentData; own?: string[]; error?: string }>(
            (resolve, reject) => { worker.once('message', resolve); worker.once('error', reject); });
        await worker.terminate();
        return message;
    };

    it('write into Object.prototype of the realm that parses them: the page, without the worker', () => {
        expect(planted()).toEqual([]);
        parseUsdData(ascii(craftedUsda()));
        expect(planted()).toEqual(['se46UsdMarker']);
    });

    it.each([['USDA text', craftedUsda], ['.usdz', craftedUsdz]])('are parsed in a worker realm (%s): the page keeps a clean Object.prototype and gets the layers', async (_label, make) => {
        const bytes = make();
        const buffer = typeof bytes === 'string' ? ascii(bytes) : bytes;
        const message = await parseInWorker(buffer);
        expect(message.error).toBeUndefined();
        // The worker's own realm took the write ...
        expect(message.own).toEqual(['se46UsdMarker']);
        // ... and this one did not.
        expect(planted()).toEqual([]);
        expect(message.data?.data.specsByPath).toBeTypeOf('object');
        expect(planted()).toEqual([]);
    });

    it('come back from the worker as layers that compose to the scene USDLoader builds', async () => {
        for (const buffer of [ascii(triangleUsda()), triangleUsdz()]) {
            const message = await parseInWorker(buffer.slice(0));
            expect(message.error).toBeUndefined();
            const { data, assets, basePath } = message.data!;
            const scene = new USDComposer(DefaultLoadingManager).compose(data, assets, {}, basePath);
            expect(describeScene(scene)).toEqual(describeScene(new USDLoader().parse(buffer)));
        }
    });
});
