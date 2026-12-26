import { describe, expect, it } from 'vitest';
import { PagedPhotoList, photoAssetsPage } from '../utils/usePagedPhotoQuery';
import type { PagedPhotoPage, PagedPhotoState } from '../utils/usePagedPhotoQuery';

interface Row {
    id: number;
}

type Page = PagedPhotoPage<Row, string>;

/** A request the test answers by hand, in whatever order it likes. */
interface Pending {
    offset: number;
    signal: AbortSignal;
    resolve: (page: Page) => void;
    reject: (error: unknown) => void;
}

const rows = (from: number, count: number): Row[] => Array.from({ length: count }, (_, i) => ({ id: from + i }));

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A list whose fetcher parks every request in `pending`. */
const manualList = (pageSize = 2, maxEmptyPages = 3) => {
    const pending: Pending[] = [];
    const states: PagedPhotoState<Row, string>[] = [];
    const list = new PagedPhotoList<Row, string>({
        pageSize,
        maxEmptyPages,
        fetchPage: (offset, signal) => new Promise<Page>((resolve, reject) => {
            pending.push({ offset, signal, resolve, reject });
        }),
        onChange: (state) => states.push(state),
    });
    return { list, pending, states };
};

/**
 * A server holding rows 0..total-1 where only the rows `visible` keeps can be
 * seen, paged like the photo APIs: `pageSize` DB rows scanned per request,
 * `next_offset` = rows consumed.
 */
const scriptedServer = (total: number, pageSize: number, visible: (row: number) => boolean) => {
    const asked: number[] = [];
    const fetchPage = async (offset: number): Promise<Page> => {
        asked.push(offset);
        const end = Math.min(total, offset + pageSize);
        const items: Row[] = [];
        for (let row = offset; row < end; row += 1) if (visible(row)) items.push({ id: row });
        return { items, nextOffset: end, hasMore: end < total, meta: `from ${offset}` };
    };
    return { asked, fetchPage };
};

describe('PagedPhotoList', () => {
    it('drops the answer of a key that is no longer open, whatever order they arrive in (PA-277)', async () => {
        const { list, pending } = manualList();
        list.open('person:1');
        list.open('person:2');
        expect(pending).toHaveLength(2);
        // Opening person 2 aborted person 1's request.
        expect(pending[0].signal.aborted).toBe(true);
        expect(pending[1].signal.aborted).toBe(false);

        pending[1].resolve({ items: rows(20, 2), nextOffset: 2, hasMore: false });
        await flush();
        // The slow answer for person 1 lands last and must not win.
        pending[0].resolve({ items: rows(10, 2), nextOffset: 2, hasMore: true });
        await flush();

        expect(list.snapshot.items.map((row) => row.id)).toEqual([20, 21]);
        expect(list.snapshot.hasMore).toBe(false);
        expect(list.snapshot.loading).toBe(false);
    });

    it('drops a page of more that was asked for before a reload', async () => {
        const { list, pending } = manualList();
        list.open('album:1');
        pending[0].resolve({ items: rows(0, 2), nextOffset: 2, hasMore: true });
        await flush();
        list.loadMore();
        list.reload();
        expect(pending[1].signal.aborted).toBe(true);
        pending[2].resolve({ items: rows(100, 2), nextOffset: 2, hasMore: true });
        await flush();
        pending[1].resolve({ items: rows(2, 2), nextOffset: 4, hasMore: false });
        await flush();
        expect(list.snapshot.items.map((row) => row.id)).toEqual([100, 101]);
        expect(list.snapshot.hasMore).toBe(true);
    });

    it('keeps reading past pages the server filtered to nothing, up to the cap (PA-240)', async () => {
        // 100 rows, 10 scanned per request, only row 55 is visible: pages 0..4
        // come back empty with has_more still true.
        const server = scriptedServer(100, 10, (row) => row === 55);
        const list = new PagedPhotoList<Row, string>({
            pageSize: 10,
            maxEmptyPages: 3,
            fetchPage: server.fetchPage,
            onChange: () => undefined,
        });
        list.open('timeline');
        await flush();
        // One page asked for + 3 empty ones allowed, then control goes back
        // to the view with has_more still true.
        expect(server.asked).toEqual([0, 10, 20, 30]);
        expect(list.snapshot.items).toEqual([]);
        expect(list.snapshot.hasMore).toBe(true);
        expect(list.snapshot.requestCount).toBe(4);

        // The sentinel asks again (requestCount moved); the next call finds row 55.
        list.loadMore();
        await flush();
        expect(server.asked).toEqual([0, 10, 20, 30, 40, 50]);
        expect(list.snapshot.items.map((row) => row.id)).toEqual([55]);
        expect(list.snapshot.hasMore).toBe(true);
        expect(list.snapshot.requestCount).toBe(6);
    });

    it('stops when next_offset does not move', async () => {
        let calls = 0;
        const list = new PagedPhotoList<Row, string>({
            pageSize: 2,
            fetchPage: async () => {
                calls += 1;
                return { items: [], nextOffset: 0, hasMore: true };
            },
            onChange: () => undefined,
        });
        list.open('stuck');
        await flush();
        expect(calls).toBe(1);
        expect(list.snapshot.hasMore).toBe(false);
    });

    it('reloads as many rows as are loaded, in one replace, and continues after them (PA-239)', async () => {
        const server = scriptedServer(20, 2, () => true);
        const states: PagedPhotoState<Row, string>[] = [];
        const list = new PagedPhotoList<Row, string>({
            pageSize: 2,
            fetchPage: server.fetchPage,
            onChange: (state) => states.push(state),
        });
        list.open('timeline');
        await flush();
        list.loadMore();
        await flush();
        list.loadMore();
        await flush();
        expect(list.snapshot.items).toHaveLength(6);

        server.asked.length = 0;
        states.length = 0;
        list.reload({ keepLoaded: true, silent: true });
        await flush();
        expect(server.asked).toEqual([0, 2, 4]);
        expect(list.snapshot.items.map((row) => row.id)).toEqual([0, 1, 2, 3, 4, 5]);
        // Silent: the list never went to `loading` (the view keeps its rows),
        // and it was replaced once, not page by page.
        expect(states.some((state) => state.loading)).toBe(false);
        expect(states.filter((state) => state.items.length > 0)).toHaveLength(1);
        // The meta is the first page's.
        expect(list.snapshot.meta).toBe('from 0');

        list.loadMore();
        await flush();
        expect(server.asked).toEqual([0, 2, 4, 6]);
        expect(list.snapshot.items).toHaveLength(8);
    });

    it('does not add a row twice when pages overlap', async () => {
        const { list, pending } = manualList();
        list.open('album:1');
        pending[0].resolve({ items: rows(0, 2), nextOffset: 2, hasMore: true });
        await flush();
        list.loadMore();
        pending[1].resolve({ items: [{ id: 1 }, { id: 2 }], nextOffset: 4, hasMore: false });
        await flush();
        expect(list.snapshot.items.map((row) => row.id)).toEqual([0, 1, 2]);
    });

    it('asks for the next page earlier by the rows removed before it (PA-281)', async () => {
        const { list, pending } = manualList();
        list.open('album:1');
        pending[0].resolve({ items: rows(0, 2), nextOffset: 2, hasMore: true });
        await flush();
        list.setItems((items) => items.filter((row) => row.id !== 0));
        list.shiftNextOffset(-1);
        list.loadMore();
        expect(pending[1].offset).toBe(1);
    });

    it('drops a page of more that was asked for at an offset that has since shifted', async () => {
        const { list, pending } = manualList();
        list.open('album:1');
        pending[0].resolve({ items: rows(0, 2), nextOffset: 2, hasMore: true });
        await flush();
        list.loadMore();
        list.shiftNextOffset(-1);
        expect(pending[1].signal.aborted).toBe(true);
        expect(list.snapshot.loadingMore).toBe(false);
        list.loadMore();
        expect(pending[2].offset).toBe(1);
    });

    it('does not read the open key again, but does after a failure or an invalidate', async () => {
        const { list, pending } = manualList();
        list.open('timeline');
        list.open('timeline');
        expect(pending).toHaveLength(1);
        pending[0].reject(new Error('boom'));
        await flush();
        list.open('timeline');
        expect(pending).toHaveLength(2);
        pending[1].resolve({ items: rows(0, 1), nextOffset: 1, hasMore: false });
        await flush();
        list.open('timeline');
        expect(pending).toHaveLength(2);
        list.invalidate();
        list.open('timeline');
        expect(pending).toHaveLength(3);
    });

    it('comes back to every loaded row, without a spinner, after an invalidate (PA-239, PA-279)', async () => {
        const server = scriptedServer(20, 2, () => true);
        const states: PagedPhotoState<Row, string>[] = [];
        const list = new PagedPhotoList<Row, string>({
            pageSize: 2,
            fetchPage: server.fetchPage,
            onChange: (state) => states.push(state),
        });
        list.open('search');
        await flush();
        list.loadMore();
        await flush();
        list.loadMore();
        await flush();
        expect(list.snapshot.items).toHaveLength(6);

        // A person was opened from the list, and photos changed meanwhile.
        list.invalidate();
        states.length = 0;
        list.open('search');
        await flush();

        expect(list.snapshot.items.map((row) => row.id)).toEqual([0, 1, 2, 3, 4, 5]);
        expect(states.every((state) => state.items.length === 6 && !state.loading)).toBe(true);
    });

    it('clears at once on a new key only when asked to, and on null always', async () => {
        const { list, pending } = manualList();
        list.open('person:1', { clear: true });
        pending[0].resolve({ items: rows(0, 2), nextOffset: 2, hasMore: false });
        await flush();
        list.open('search:a');
        expect(list.snapshot.items).toHaveLength(2);
        list.open('person:2', { clear: true });
        expect(list.snapshot.items).toEqual([]);
        list.open(null);
        expect(list.snapshot.loading).toBe(false);
        expect(pending.every((request, index) => index === 0 || request.signal.aborted)).toBe(true);
    });

    it('reports failures but not cancellations', async () => {
        const errors: string[] = [];
        const pending: Pending[] = [];
        const list = new PagedPhotoList<Row, string>({
            pageSize: 2,
            fetchPage: (offset, signal) => new Promise<Page>((resolve, reject) => {
                pending.push({ offset, signal, resolve, reject });
            }),
            onChange: () => undefined,
            onError: (_error, phase) => errors.push(phase),
        });
        list.open('a');
        pending[0].reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        await flush();
        expect(errors).toEqual([]);
        list.open('b');
        pending[1].reject(new Error('500'));
        await flush();
        expect(errors).toEqual(['open']);
        expect(list.snapshot.loading).toBe(false);
    });
});

describe('photoAssetsPage', () => {
    it('reads next_offset and has_more, and falls back to the rows returned', () => {
        expect(photoAssetsPage({ assets: [{ id: 1 }], next_offset: 40, has_more: true }, 0)).toMatchObject({
            nextOffset: 40,
            hasMore: true,
        });
        expect(photoAssetsPage({ assets: [{ id: 1 }, { id: 2 }] }, 10)).toMatchObject({ nextOffset: 12, hasMore: false });
        expect(photoAssetsPage(null, 0)).toEqual({ items: [], nextOffset: 0, hasMore: false });
    });
});
