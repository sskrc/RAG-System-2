import { describe, expect, it } from 'vitest';
import {
    duplicateDeletionTargets,
    pruneDeletedFromGroups,
} from '../utils/useDuplicateDelete';
import type { SimilarityGroup } from '../photoTypes';
import type { PhotoAsset } from '../photoShared';

const asset = (id: number, ino = id * 100): PhotoAsset =>
    ({
        id,
        ino,
        filename: `photo-${id}.jpg`,
        virtual_path: `/photos/photo-${id}.jpg`,
        media_type: 'image',
    }) as PhotoAsset;

const group = (id: number, ids: number[]): SimilarityGroup => ({
    id,
    reason: 'phash',
    status: 'open',
    items: ids.map((assetId) => ({ asset: asset(assetId) })) as SimilarityGroup['items'],
});

describe('duplicateDeletionTargets', () => {
    it('deletes everything the user did not keep', () => {
        const targets = duplicateDeletionTargets(group(1, [10, 11, 12]), [11]);
        expect(targets.map((a) => a.id)).toEqual([10, 12]);
    });

    it('deletes nothing when every item is kept', () => {
        expect(duplicateDeletionTargets(group(1, [10, 11]), [10, 11])).toEqual([]);
    });

    // The modal lets every row be unticked; that must not mean "delete the
    // whole group".
    it('deletes nothing when nothing is kept', () => {
        expect(duplicateDeletionTargets(group(1, [10, 11]), [])).toEqual([]);
    });

    it('deletes nothing without a group', () => {
        expect(duplicateDeletionTargets(null, [10])).toEqual([]);
    });
});

describe('pruneDeletedFromGroups', () => {
    it('removes the deleted assets and any group left with one item', () => {
        const groups = [group(1, [10, 11, 12]), group(2, [20, 21])];
        const pruned = pruneDeletedFromGroups(groups, [asset(11), asset(20)]);
        expect(pruned.map((g) => g.id)).toEqual([1]);
        expect(pruned[0].items.map((item) => item.asset.id)).toEqual([10, 12]);
    });

    it('matches on the inode too, for assets re-reported under a new id', () => {
        const groups = [group(1, [10, 11, 12])];
        const pruned = pruneDeletedFromGroups(groups, [
            { id: 999, ino: 1000 }, // same file as asset 10 (ino 10 * 100)
        ]);
        expect(pruned[0].items.map((item) => item.asset.id)).toEqual([11, 12]);
    });

    it('leaves untouched groups alone', () => {
        const groups = [group(1, [10, 11])];
        expect(pruneDeletedFromGroups(groups, [])).toEqual(groups);
    });
});
