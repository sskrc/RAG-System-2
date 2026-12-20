import { describe, expect, it } from 'vitest';
import type { FsEvent } from '../../../../hooks/useFsWatcher';
import { fsEventTargets, movesShownFolder } from '../useLiveInodeSync';

const event = (type: string, ino?: number) => ({ type, ino, parent_ino: 1 }) as FsEvent;

describe('fsEventTargets', () => {
    it('removes deleted rows and reads renamed or changed ones again', () => {
        const targets = fsEventTargets([
            event('file_deleted', 1),
            event('directory_deleted', 2),
            event('renamed', 3),
            event('file_created', 4),
            event('file_modified', 5),
            event('acl_updated', 6),
            event('something_else', 7),
            event('file_deleted'),
        ], new Set());
        expect([...targets.remove]).toEqual([1, 2]);
        expect([...targets.refresh]).toEqual([3, 4, 5, 6]);
        expect([...targets.thumbnails]).toEqual([]);
    });

    it("skips an upload's own events but still asks for its new thumbnail", () => {
        const targets = fsEventTargets([event('file_created', 9), event('attributes_changed', 9), event('attributes_changed', 10)], new Set([9]));
        expect([...targets.refresh]).toEqual([10]);
        expect([...targets.thumbnails]).toEqual([9, 10]);
    });
});

describe('movesShownFolder (code-leftovers-2026-12-20.md L8)', () => {
    const shown = new Set([5, 9]);
    it('is the open folder, or one above it, renamed, deleted or its access changed', () => {
        expect(movesShownFolder({ type: 'renamed', ino: 9, old_parent_ino: 5, new_parent_ino: 5 }, shown)).toBe(true);
        expect(movesShownFolder({ type: 'directory_deleted', ino: 5, parent_ino: 1 }, shown)).toBe(true);
        expect(movesShownFolder({ type: 'acl_updated', ino: 9 }, shown)).toBe(true);
    });
    it('is not a row of the folder, nor another change of the folder', () => {
        expect(movesShownFolder({ type: 'renamed', ino: 12, old_parent_ino: 9, new_parent_ino: 9 }, shown)).toBe(false);
        expect(movesShownFolder({ type: 'file_modified', ino: 9 }, shown)).toBe(false);
        expect(movesShownFolder({ type: 'attributes_changed', ino: 9 }, shown)).toBe(false);
    });
});
