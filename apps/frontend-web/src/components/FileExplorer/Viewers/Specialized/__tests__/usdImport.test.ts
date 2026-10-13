import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parseUsdData } from '../usdParse';
import { ascii, triangleUsda } from './threeCrafted';

// usdImport.ts starts one worker per file, ends it before the page looks at the
// answer, and composes the scene on the page (SE-46). A stand-in worker records
// what the page does to it.

class FakeWorker {
    static all: FakeWorker[] = [];
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onerror: ((event: { message: string; preventDefault: () => void }) => void) | null = null;
    onmessageerror: (() => void) | null = null;
    terminated = false;
    posted: Array<{ message: unknown; transfer: unknown[] | undefined }> = [];
    constructor() { FakeWorker.all.push(this); }
    postMessage(message: unknown, transfer?: unknown[]) { this.posted.push({ message, transfer }); }
    terminate() { this.terminated = true; }
}

vi.mock('../usdImport.worker?worker', () => ({ default: FakeWorker }));

const { readUsd, importUsd } = await import('../usdImport');

beforeEach(() => { FakeWorker.all = []; });

describe('readUsd', () => {
    it('hands the buffer over, resolves with the layers and ends the worker', async () => {
        const buffer = new ArrayBuffer(8);
        const pending = readUsd(buffer);
        const [worker] = FakeWorker.all;
        expect(worker.posted).toHaveLength(1);
        expect(worker.posted[0].transfer).toEqual([buffer]);
        const data = { data: { specsByPath: {} }, assets: {}, basePath: '' };
        worker.onmessage?.({ data: { id: 0, data } });
        await expect(pending).resolves.toEqual(data);
        expect(worker.terminated).toBe(true);
    });

    it('starts a fresh worker for every file', async () => {
        const doc = { data: { specsByPath: {} }, assets: {}, basePath: '' };
        const first = readUsd(new ArrayBuffer(1));
        FakeWorker.all[0].onmessage?.({ data: { id: 0, data: doc } });
        await first;
        const second = readUsd(new ArrayBuffer(1));
        expect(FakeWorker.all).toHaveLength(2);
        expect(FakeWorker.all[0].terminated).toBe(true);
        expect(FakeWorker.all[1].terminated).toBe(false);
        FakeWorker.all[1].onmessage?.({ data: { id: 0, data: doc } });
        await second;
    });

    it('rejects with the parser error and ends the worker', async () => {
        const pending = readUsd(new ArrayBuffer(1));
        const [worker] = FakeWorker.all;
        worker.onmessage?.({ data: { id: 0, error: 'bad file' } });
        await expect(pending).rejects.toThrow('bad file');
        expect(worker.terminated).toBe(true);
    });

    it('rejects when the worker fails or sends something unreadable', async () => {
        const failing = readUsd(new ArrayBuffer(1));
        const prevented = vi.fn();
        FakeWorker.all[0].onerror?.({ message: 'out of memory', preventDefault: prevented });
        await expect(failing).rejects.toThrow('out of memory');
        expect(prevented).toHaveBeenCalled();
        expect(FakeWorker.all[0].terminated).toBe(true);

        const unreadable = readUsd(new ArrayBuffer(1));
        FakeWorker.all[1].onmessageerror?.();
        await expect(unreadable).rejects.toThrow(/could not read/);
        expect(FakeWorker.all[1].terminated).toBe(true);
    });
});

describe('importUsd', () => {
    it('composes the scene on the page from what the worker sent, after the worker is ended', async () => {
        const pending = importUsd(new ArrayBuffer(8));
        const [worker] = FakeWorker.all;
        worker.onmessage?.({ data: { id: 0, data: parseUsdData(ascii(triangleUsda())) } });
        const scene = await pending;
        expect(worker.terminated).toBe(true);
        const names: string[] = [];
        scene.traverse((object) => names.push(object.name));
        expect(names).toContain('Tri');
    });
});
