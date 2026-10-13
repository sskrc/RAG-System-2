import { beforeEach, describe, expect, it, vi } from 'vitest';

// fitImport.ts starts one worker per file and ends it before the page looks at
// the answer (SE-45). A stand-in worker records what the page does to it.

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

vi.mock('../fitImport.worker?worker', () => ({ default: FakeWorker }));

const { importFit } = await import('../fitImport');

beforeEach(() => { FakeWorker.all = []; });

describe('importFit', () => {
    it('hands the buffer over, resolves with the answer and ends the worker', async () => {
        const buffer = new ArrayBuffer(8);
        const pending = importFit(buffer);
        const [worker] = FakeWorker.all;
        expect(worker.posted).toHaveLength(1);
        expect(worker.posted[0].transfer).toEqual([buffer]);
        const data = { recordCount: 1, points: [{ lat: 1, lon: 2, alt: null, time: null }], sessions: [] };
        worker.onmessage?.({ data: { id: 0, data } });
        await expect(pending).resolves.toEqual(data);
        expect(worker.terminated).toBe(true);
    });

    it('starts a fresh worker for every file', async () => {
        const first = importFit(new ArrayBuffer(1));
        FakeWorker.all[0].onmessage?.({ data: { id: 0, data: { recordCount: 0, points: [], sessions: [] } } });
        await first;
        const second = importFit(new ArrayBuffer(1));
        expect(FakeWorker.all).toHaveLength(2);
        expect(FakeWorker.all[0].terminated).toBe(true);
        expect(FakeWorker.all[1].terminated).toBe(false);
        FakeWorker.all[1].onmessage?.({ data: { id: 0, data: { recordCount: 0, points: [], sessions: [] } } });
        await second;
    });

    it('rejects with the parser error and ends the worker', async () => {
        const pending = importFit(new ArrayBuffer(1));
        const [worker] = FakeWorker.all;
        worker.onmessage?.({ data: { id: 0, error: 'bad file' } });
        await expect(pending).rejects.toThrow('bad file');
        expect(worker.terminated).toBe(true);
    });

    it('rejects when the worker fails or sends something unreadable', async () => {
        const failing = importFit(new ArrayBuffer(1));
        const prevented = vi.fn();
        FakeWorker.all[0].onerror?.({ message: 'out of memory', preventDefault: prevented });
        await expect(failing).rejects.toThrow('out of memory');
        expect(prevented).toHaveBeenCalled();
        expect(FakeWorker.all[0].terminated).toBe(true);

        const unreadable = importFit(new ArrayBuffer(1));
        FakeWorker.all[1].onmessageerror?.();
        await expect(unreadable).rejects.toThrow(/could not read/);
        expect(FakeWorker.all[1].terminated).toBe(true);
    });

    it('ends the worker and rejects when the buffer cannot be handed over', async () => {
        const buffer = new ArrayBuffer(8);
        // Already detached by an earlier import of the same buffer.
        structuredClone(buffer, { transfer: [buffer] });
        FakeWorker.prototype.postMessage = function postMessage(this: FakeWorker, message: unknown, transfer?: unknown[]) {
            if (transfer) structuredClone(message, { transfer: transfer as Transferable[] });
            this.posted.push({ message, transfer });
        };
        try {
            await expect(importFit(buffer)).rejects.toThrow();
            expect(FakeWorker.all).toHaveLength(1);
            expect(FakeWorker.all[0].terminated).toBe(true);
        } finally {
            FakeWorker.prototype.postMessage = function postMessage(this: FakeWorker, message: unknown, transfer?: unknown[]) {
                this.posted.push({ message, transfer });
            };
        }
    });
});
