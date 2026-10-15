import { describe, expect, it } from 'vitest';
import type { Inode } from '../../../../types';
import { sortExplorerFiles } from '../useExplorerView';

const node = (id: number, name: string, extra: Partial<Inode> = {}): Inode => ({
    id, name, parent_id: 1, kind: 'File', size: 0, mtime: '2026-10-01T00:00:00Z', ...extra,
} as Inode);

const files = [
    node(1, 'b.txt', { size: 30, mtime: '2026-10-03T00:00:00Z' }),
    node(2, 'Zeta', { kind: 'Directory' }),
    node(3, 'A.md', { size: 10, mtime: '2026-10-01T00:00:00Z' }),
    node(4, '.hidden', { size: 20 }),
    node(5, 'alpha', { kind: 'Directory' }),
    node(6, 'c.png', { size: 20, mtime: '2026-10-02T00:00:00Z' }),
];
const names = (list: Inode[]) => list.map((file) => file.name);

describe('sortExplorerFiles', () => {
    it('puts folders first and sorts names without case, both ways', () => {
        expect(names(sortExplorerFiles(files, { search: '', sort: { key: 'name', direction: 'asc' }, showHidden: false })))
            .toEqual(['alpha', 'Zeta', 'A.md', 'b.txt', 'c.png']);
        expect(names(sortExplorerFiles(files, { search: '', sort: { key: 'name', direction: 'desc' }, showHidden: false })))
            .toEqual(['Zeta', 'alpha', 'c.png', 'b.txt', 'A.md']);
    });

    it('sorts by size and by time, folders still first', () => {
        expect(names(sortExplorerFiles(files, { search: '', sort: { key: 'size', direction: 'desc' }, showHidden: false })).slice(2))
            .toEqual(['b.txt', 'c.png', 'A.md']);
        expect(names(sortExplorerFiles(files, { search: '', sort: { key: 'mtime', direction: 'asc' }, showHidden: false })).slice(2))
            .toEqual(['A.md', 'c.png', 'b.txt']);
    });

    it('filters by the search, and shows dot files only when asked', () => {
        expect(names(sortExplorerFiles(files, { search: 'A', sort: { key: 'name', direction: 'asc' }, showHidden: false })))
            .toEqual(['alpha', 'Zeta', 'A.md']);
        expect(names(sortExplorerFiles(files, { search: 'hid', sort: { key: 'name', direction: 'asc' }, showHidden: true })))
            .toEqual(['.hidden']);
        expect(sortExplorerFiles(files, { search: 'hid', sort: { key: 'name', direction: 'asc' }, showHidden: false })).toEqual([]);
    });
});
