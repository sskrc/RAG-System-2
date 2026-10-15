import { describe, expect, it } from 'vitest';
import { affectsFolder, type FsEvent } from '../useFsWatcher';

const event = (fields: Partial<FsEvent> & { type: FsEvent['type'] }) => fields as FsEvent;

describe('affectsFolder', () => {
    it('takes events about the rows of the folder, moves in and out included', () => {
        expect(affectsFolder(event({ type: 'file_created', ino: 9, parent_ino: 5 }), 5)).toBe(true);
        expect(affectsFolder(event({ type: 'renamed', ino: 9, old_parent_ino: 5, new_parent_ino: 7 }), 5)).toBe(true);
        expect(affectsFolder(event({ type: 'renamed', ino: 9, old_parent_ino: 7, new_parent_ino: 5 }), 5)).toBe(true);
        expect(affectsFolder(event({ type: 'file_created', ino: 9, parent_ino: 6 }), 5)).toBe(false);
    });

    it('takes changes to the folder itself only where they show (its contents, its access, its thumbnail)', () => {
        expect(affectsFolder(event({ type: 'file_modified', ino: 5 }), 5)).toBe(true);
        expect(affectsFolder(event({ type: 'acl_updated', ino: 5 }), 5)).toBe(true);
        expect(affectsFolder(event({ type: 'attributes_changed', ino: 5 }), 5)).toBe(true);
        expect(affectsFolder(event({ type: 'file_deleted', ino: 5 }), 5)).toBe(false);
    });
});
