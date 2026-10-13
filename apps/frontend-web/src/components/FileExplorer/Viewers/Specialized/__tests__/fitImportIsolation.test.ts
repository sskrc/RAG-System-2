import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import FitParser from 'fit-file-parser';
import ts from 'typescript';
import { afterEach, describe, expect, it } from 'vitest';

// SE-45: fit-file-parser writes `developerFields[developer_data_index]
// [field_definition_number] = fields` with a name the file chooses, so a file
// whose developer field turns developer_data_index into "__proto__" writes
// into Array.prototype of the realm that parses it. The viewer used to parse
// on the page; it parses in a worker now (fitImport.ts, fitParse.ts).

const here = (name: string) => fileURLToPath(new URL(`../${name}`, import.meta.url));
const read = (name: string) => readFileSync(here(name), 'utf8');

const bytes = (...parts: Array<number | number[] | string>): number[] =>
    parts.flatMap((part) => typeof part === 'string'
        ? [...Buffer.from(part, 'latin1')]
        : Array.isArray(part) ? part : [part]);
const int32 = (value: number) => {
    const b = Buffer.alloc(4);
    b.writeInt32LE(value);
    return [...b];
};
const semicircles = (degrees: number) => Math.round(degrees * 2 ** 31 / 180);

/**
 * A FIT file with one track point at (35, 139) and a field_description whose
 * developer_data_index is rewritten to "__proto__" by a developer field of the
 * same name, with field_definition_number 7: the write lands on
 * Array.prototype[7].
 */
const craftedFit = (): ArrayBuffer => {
    const body = bytes(
        // local 0 = field_description (206): developer_data_index, field_definition_number, fit_base_type_id, field_name[21]
        0x40, 0, 0, 206, 0, 4, 0, 1, 2, 1, 1, 2, 2, 1, 2, 3, 21, 7,
        // developer field 0 of developer data 0 is a string called developer_data_index
        0x00, 0, 0, 7, 'developer_data_index\0',
        // local 1 = field_description again, with one developer field: field 0, 10 bytes, developer data 0
        0x61, 0, 0, 206, 0, 2, 1, 1, 2, 2, 1, 2, 1, 0, 10, 0,
        // field_definition_number 7, base type uint8, and the developer field's value "__proto__"
        0x01, 7, 2, '__proto__\0',
        // local 2 = record (20): position_lat, position_long (sint32)
        0x42, 0, 0, 20, 0, 2, 0, 4, 0x85, 1, 4, 0x85,
        0x02, int32(semicircles(35)), int32(semicircles(139)),
    );
    const header = bytes(14, 0x20, 0, 0, [body.length & 255, (body.length >> 8) & 255, 0, 0], '.FIT', 0, 0);
    return new Uint8Array([...header, ...body, 0, 0]).buffer;
};

const polluted = () => Object.getOwnPropertyNames(Array.prototype).filter((name) => /^\d+$/.test(name));

describe('the crafted FIT file', () => {
    afterEach(() => {
        for (const name of polluted()) delete (Array.prototype as unknown as Record<string, unknown>)[name];
    });

    it('writes into Array.prototype of the realm that parses it (fit-file-parser 3.1.3)', async () => {
        const parser = new FitParser({ force: true, mode: 'list' });
        const data = await new Promise<{ records?: unknown[] }>((resolve, reject) => {
            parser.parse(craftedFit(), (error: unknown, result: { records?: unknown[] }) => error ? reject(error) : resolve(result));
        });
        expect(data.records).toHaveLength(1);
        expect(polluted()).toEqual(['7']);
    });

    it('is parsed in a worker realm: the page keeps a clean Array.prototype and gets the track', async () => {
        // fitParse.ts as the worker runs it: compiled, with the parser named by
        // its file (a data: module has no node_modules to look in).
        const parserEntry = join(dirname(dirname(createRequire(import.meta.url).resolve('fit-file-parser'))), 'fit-parser.js');
        const compiled = ts.transpileModule(read('fitParse.ts'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } })
            .outputText.replace("'fit-file-parser'", JSON.stringify(pathToFileURL(parserEntry).href));
        expect(compiled).toContain(pathToFileURL(parserEntry).href);
        const url = JSON.stringify(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);
        const worker = new Worker(`
            const { parentPort, workerData } = require('node:worker_threads');
            import(${url}).then(async ({ parseFitData }) => {
                const data = await parseFitData(workerData.buffer);
                const own = Object.getOwnPropertyNames(Array.prototype).filter((n) => /^\\d+$/.test(n));
                parentPort.postMessage({ data, own });
            }, (error) => parentPort.postMessage({ error: String(error) }));
        `, { eval: true, workerData: { buffer: craftedFit() } });
        const message = await new Promise<{ data?: { recordCount: number; points: Array<{ lat: number; lon: number }> }; own?: string[]; error?: string }>(
            (resolve, reject) => { worker.once('message', resolve); worker.once('error', reject); });
        await worker.terminate();
        expect(message.error).toBeUndefined();
        // The worker's own realm took the write ...
        expect(message.own).toEqual(['7']);
        // ... and this one did not.
        expect(polluted()).toEqual([]);
        expect(message.data?.recordCount).toBe(1);
        expect(message.data?.points[0].lat).toBeCloseTo(35, 4);
        expect(message.data?.points[0].lon).toBeCloseTo(139, 4);
    });
});

describe('GeoMapPreview', () => {
    it('does not load fit-file-parser, or run a parse, on the page', () => {
        const preview = read('GeoMapPreview.tsx');
        expect(preview).not.toMatch(/fit-file-parser/);
        expect(preview).not.toMatch(/parser\.parse\(/);
        expect(preview).toContain("from './fitImport'");
    });

    it('keeps fit-file-parser inside the worker module', () => {
        const importers = ['fitParse.ts', 'fitImport.ts', 'fitImport.worker.ts']
            .filter((name) => /from 'fit-file-parser'|import\('fit-file-parser'\)/.test(read(name)));
        expect(importers).toEqual(['fitParse.ts']);
        expect(read('fitImport.worker.ts')).toContain("from './fitParse'");
        expect(read('fitImport.ts')).toContain("from './fitImport.worker?worker'");
    });
});
