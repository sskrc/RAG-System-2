// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Inode } from '../../../../types';
import { useDirectoryListing } from '../useDirectoryListing';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const get = vi.fn();
vi.mock('../../../../lib/api', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../../../lib/api')>()),
    apiClient: { get: (...args: unknown[]) => get(...args) },
}));

/** The stream the hook opens, driven by the test. */
class FakeEventSource {
    static last: FakeEventSource | null = null;
    onmessage: ((event: MessageEvent<string>) => void) | null = null;
    onerror: (() => void) | null = null;
    closed = false;
    private listeners = new Map<string, ((event: MessageEvent<string>) => void)[]>();
    constructor() {
        FakeEventSource.last = this;
    }
    addEventListener(type: string, listener: (event: MessageEvent<string>) => void) {
        this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
    }
    close() {
        this.closed = true;
    }
    row(inode: Inode) {
        this.onmessage?.({ data: JSON.stringify(inode) } as MessageEvent<string>);
    }
    emit(type: string, data = 'done') {
        this.listeners.get(type)?.forEach((listener) => listener({ data } as MessageEvent<string>));
    }
}

const node = (id: number, kind = 'File', size = 0) => ({ id, name: `n${id}`, parent_id: 7, kind, size }) as Inode;

let host: HTMLDivElement;
let root: Root;
let listing: ReturnType<typeof useDirectoryListing>;
const capture = (value: ReturnType<typeof useDirectoryListing>) => { listing = value; };
const Harness = ({ out }: { out: (value: ReturnType<typeof useDirectoryListing>) => void }) => {
    out(useDirectoryListing(7));
    return null;
};
const frames = () => act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
});

beforeEach(async () => {
    vi.stubGlobal('EventSource', FakeEventSource);
    get.mockReset();
    host = document.createElement('div');
    root = createRoot(host);
    await act(async () => root.render(<Harness out={capture} />));
});

afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
});

describe('useDirectoryListing', () => {
    // explorer-huge-folders-2026-12-11.md: the rows come before the sizes.
    it('shows the rows at `listed` and puts the folder sizes in as they come', async () => {
        const source = FakeEventSource.last!;
        await act(async () => {
            source.row(node(1, 'Directory'));
            source.row(node(2, 'File', 5));
            source.emit('listed');
        });
        expect(listing.loading).toBe(false);
        expect(listing.sizesPending).toBe(true);
        expect(listing.files.map((row) => row.size)).toEqual([0, 5]);

        await act(async () => source.emit('sizes', JSON.stringify({ 1: 4096 })));
        await frames();
        expect(listing.files.find((row) => row.id === 1)?.size).toBe(4096);

        await act(async () => source.emit('end'));
        expect(listing.sizesPending).toBe(false);
        expect(source.closed).toBe(true);
    });

    it('keeps the rows when the stream breaks after `listed`', async () => {
        const source = FakeEventSource.last!;
        await act(async () => {
            source.row(node(1, 'Directory'));
            source.emit('listed');
            source.onerror?.();
        });
        expect(get).not.toHaveBeenCalled();
        expect(listing.files.map((row) => row.id)).toEqual([1]);
        expect(listing.sizesPending).toBe(false);
    });

    // A single JSON read stopped at the server's 10,000 and nobody read
    // X-Has-More: a larger folder lost its rows without a word.
    it('reads the whole folder page by page when the stream breaks before `listed`', async () => {
        get
            .mockResolvedValueOnce({ data: [node(1), node(2)], headers: { 'x-has-more': 'true', 'x-next-offset': '2' } })
            .mockResolvedValueOnce({ data: [node(3)], headers: { 'x-has-more': 'false', 'x-next-offset': '3' } });
        const source = FakeEventSource.last!;
        await act(async () => {
            source.row(node(1));
            source.onerror?.();
        });
        await frames();
        expect(get).toHaveBeenCalledTimes(2);
        expect(get.mock.calls[1][1]).toMatchObject({ params: { offset: 2 } });
        expect(listing.files.map((row) => row.id)).toEqual([1, 2, 3]);
        expect(listing.loading).toBe(false);
    });

    it('keeps the folder sizes on screen through a silent reload', async () => {
        const first = FakeEventSource.last!;
        await act(async () => {
            first.row(node(1, 'Directory'));
            first.row(node(2, 'Directory'));
            first.emit('listed');
            first.emit('sizes', JSON.stringify({ 1: 300, 2: 0 }));
            first.emit('end');
        });
        await act(async () => listing.reload({ silent: true }));
        const second = FakeEventSource.last!;
        expect(second).not.toBe(first);
        await act(async () => {
            second.row(node(1, 'Directory'));
            second.row(node(2, 'Directory'));
            second.row(node(3, 'Directory'));
            second.emit('listed');
        });
        // The new folder reads 0 until its size comes; the others keep theirs,
        // and nothing says "still counting" for an empty folder.
        expect(listing.files.map((row) => [row.id, row.size])).toEqual([[1, 300], [2, 0], [3, 0]]);
        expect(listing.sizesPending).toBe(false);
    });

    // A burst of changes asks for a silent reload every 300 ms: one cutting
    // the read short each time, a large folder never reached the screen.
    it('runs a silent reload asked for during a read once its rows are on screen', async () => {
        const first = FakeEventSource.last!;
        await act(async () => first.row(node(1)));
        await act(async () => {
            listing.reload({ silent: true });
            listing.reload({ silent: true });
        });
        expect(FakeEventSource.last).toBe(first);
        expect(first.closed).toBe(false);
        await act(async () => first.emit('listed'));
        expect(listing.loading).toBe(false);
        const second = FakeEventSource.last!;
        expect(second).not.toBe(first);
        await act(async () => {
            second.row(node(1));
            second.row(node(2));
            second.emit('listed');
        });
        expect(FakeEventSource.last).toBe(second);
        expect(listing.files.map((row) => row.id)).toEqual([1, 2]);
    });

    it('applies a batch of changes and removals in one pass each', async () => {
        const source = FakeEventSource.last!;
        await act(async () => {
            source.row(node(1));
            source.row(node(2));
            source.emit('listed');
        });
        let here: boolean[] = [];
        await act(async () => {
            here = listing.upsert([{ ...node(2), size: 9 }, node(3), { ...node(4), parent_id: 99 }]);
            listing.remove(new Set([1]));
        });
        expect(here).toEqual([true, true, false]);
        expect(listing.files.map((row) => [row.id, row.size])).toEqual([[2, 9], [3, 0]]);
    });
});
