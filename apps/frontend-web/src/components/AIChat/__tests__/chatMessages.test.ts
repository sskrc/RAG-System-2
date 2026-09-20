import { describe, expect, it } from 'vitest';
import { presentedFilesFromUploaded, todoItemsFromPayload } from '../chatMessages';

describe('presentedFilesFromUploaded', () => {
    it('turns an executed download into cards and drops entries without a path', () => {
        const files = presentedFilesFromUploaded([
            { path: '/media/a.mp4', uuid: 'u1', size: 10 },
            { virtual_path: '/media/b.mp3', file_uuid: 'u2', kind: 'file' },
            { name: 'no path' },
            'junk',
        ]);
        expect(files).toEqual([
            { path: '/media/a.mp4', filename: 'a.mp4', uuid: 'u1', kind: undefined, size: 10, is_dir: undefined },
            { path: '/media/b.mp3', filename: 'b.mp3', uuid: 'u2', kind: 'file', size: undefined, is_dir: undefined },
        ]);
        expect(presentedFilesFromUploaded(null)).toEqual([]);
    });
});

describe('todoItemsFromPayload', () => {
    it('keeps well-formed items, defaults ids and statuses, caps at 30', () => {
        const items = todoItemsFromPayload([
            { content: 'read', status: 'in_progress', priority: 'high' },
            { id: 'x', content: 'edit', status: 'bogus' },
            { content: '   ' },
            null,
        ]);
        expect(items).toEqual([
            { id: 't1', content: 'read', status: 'in_progress', priority: 'high' },
            { id: 'x', content: 'edit', status: 'pending' },
        ]);
        expect(todoItemsFromPayload(Array.from({ length: 40 }, (_, i) => ({ content: `c${i}`, status: 'pending' })))).toHaveLength(30);
        expect(todoItemsFromPayload('nope')).toEqual([]);
    });
});
