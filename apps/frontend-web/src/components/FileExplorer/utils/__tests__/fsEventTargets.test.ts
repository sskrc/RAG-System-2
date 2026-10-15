import { describe, expect, it } from 'vitest';
import type { FsEvent } from '../../../../hooks/useFsWatcher';
import { fsEventTargets } from '../useLiveInodeSync';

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
