import { useMemo, useState } from 'react';
import type { Inode } from '../../../types';
import useEventCallback from '@rag-system/ui-kit/hooks/useEventCallback';

export interface ExplorerSort {
    key: string;
    direction: 'asc' | 'desc';
}

/**
 * The listing as shown: names matching the search, dot files only when
 * asked for, folders first, then by the sort key.
 *
 * One sort, on a key computed once per file. This used to sort by the
 * chosen key and then sort again to float directories, which happened to
 * work because Array#sort is stable but read as if the second pass undid the
 * first — and it built a Date per comparison for `mtime`, so an mtime sort
 * allocated O(n log n) of them.
 */
export const sortExplorerFiles = (
    files: Inode[],
    { search, sort, showHidden }: { search: string; sort: ExplorerSort; showHidden: boolean },
): Inode[] => {
    const needle = search.toLowerCase();
    const visible = files.filter((file) => file.name.toLowerCase().includes(needle) && (showHidden || !file.name.startsWith('.')));
    const direction = sort.direction === 'asc' ? 1 : -1;
    const keyed = visible.map((file) => {
        const raw = file[sort.key as keyof Inode];
        let value: string | number;
        if (sort.key === 'name') value = String(raw ?? '').toLowerCase();
        else if (sort.key === 'mtime') value = new Date(raw as string).getTime();
        else value = raw as string | number;
        return { file, isDirectory: file.kind === 'Directory', value };
    });
    keyed.sort((a, b) => {
        // Directories first, whatever the key and direction.
        if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
        if (a.value < b.value) return -direction;
        if (a.value > b.value) return direction;
        return 0;
    });
    return keyed.map((entry) => entry.file);
};

/** How the open folder is shown: the search, the sort (picking the same key again flips it), list or grid. */
export const useExplorerView = (files: Inode[], showHidden: boolean) => {
    const [search, setSearch] = useState('');
    const [sort, setSort] = useState<ExplorerSort>({ key: 'name', direction: 'asc' });
    const [viewMode, setViewMode] = useState<'list' | 'grid'>('list');
    const sortedFiles = useMemo(() => sortExplorerFiles(files, { search, sort, showHidden }), [files, search, sort, showHidden]);
    const sortBy = useEventCallback((key: string) => {
        setSort((current) => ({ key, direction: current.key === key && current.direction === 'asc' ? 'desc' : 'asc' }));
    });
    return { search, setSearch, sort, sortBy, viewMode, setViewMode, sortedFiles };
};
