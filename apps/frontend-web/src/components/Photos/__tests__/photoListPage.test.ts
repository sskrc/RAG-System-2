import { describe, expect, it } from 'vitest';
import { photoListPage, readAllPages, type PhotoListPage } from '../photoShared';

describe('readAllPages', () => {
    it('follows next_offset until the server says there is no more', async () => {
        // Rows 0..9; the server keeps the even ones, three to a page (PA-59).
        const asked: number[] = [];
        const fetchPage = async (offset: number): Promise<PhotoListPage<number>> => {
            asked.push(offset);
            const kept: number[] = [];
            let row = offset;
            while (row < 10 && kept.length < 3) {
                if (row % 2 === 0) kept.push(row);
                row += 1;
            }
            return { items: kept, nextOffset: row, hasMore: row < 10 };
        };
        expect(await readAllPages(fetchPage)).toEqual([0, 2, 4, 6, 8]);
        expect(asked).toEqual([0, 5]);
    });

    it('stops at maxPages and when the offset does not move', async () => {
        let calls = 0;
        const stuck = async (): Promise<PhotoListPage<number>> => {
            calls += 1;
            return { items: [calls], nextOffset: 0, hasMore: true };
        };
        expect(await readAllPages(stuck)).toEqual([1]);
        calls = 0;
        const endless = async (offset: number): Promise<PhotoListPage<number>> => ({
            items: [offset],
            nextOffset: offset + 1,
            hasMore: true,
        });
        expect(await readAllPages(endless, 3)).toEqual([0, 1, 2]);
    });
});

describe('photoListPage', () => {
    it('reads the paged body and tolerates anything else', () => {
        expect(photoListPage<number>({ clusters: [1, 2], next_offset: 7, has_more: true }, 'clusters')).toEqual({
            items: [1, 2],
            nextOffset: 7,
            hasMore: true,
        });
        expect(photoListPage<number>([1, 2], 'groups')).toEqual({ items: [], nextOffset: 0, hasMore: false });
        expect(photoListPage<number>(null, 'groups')).toEqual({ items: [], nextOffset: 0, hasMore: false });
    });
});
