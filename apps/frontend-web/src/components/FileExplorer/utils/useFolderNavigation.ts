import { useRef, useState } from 'react';
import { api, apiClient } from '../../../lib/api';
import type { Inode } from '../../../types';
import useEventCallback from '../../../hooks/useEventCallback';
import {
    getDirTokenFromUrl,
    getDirectoryUrl,
    getExplorerFolderHistoryEntry,
    getFolderHistoryState,
    setHistoryUrl,
} from './explorerUrl';

export interface Crumb {
    id: number;
    name: string;
}

export interface FolderNavigateOptions {
    /** The folder's token in the URL (its uuid); its number when not given. */
    dirToken?: string | null;
    /** 'none': a move the history already made (a restore). */
    history?: 'push' | 'none';
}

/**
 * Which folder the explorer shows, and the breadcrumbs to it. Entering a
 * folder pushes a history entry (`?dir=`), so Back returns to the folder
 * left. Every move made here bumps the restore generation: a URL restore
 * still awaiting stops instead of moving the explorer back (PA-146).
 */
export const useFolderNavigation = (rootName: string) => {
    const root: Crumb = { id: 1, name: rootName };
    const [currentIno, setCurrentIno] = useState(1);
    const [pathStack, setPathStack] = useState<Crumb[]>([root]);
    // The folder shown, for code that reads it after an await.
    const currentInoRef = useRef(1);
    const generationRef = useRef(0);

    /** Show `ino` with these breadcrumbs (a URL restore: the history is already there). */
    const show = useEventCallback((ino: number, crumbs: Crumb[]) => {
        currentInoRef.current = ino;
        setCurrentIno(ino);
        setPathStack(crumbs);
    });

    /** Enter `ino`. False when it is the folder already shown. */
    const navigate = useEventCallback((ino: number, name: string, options: FolderNavigateOptions = {}): boolean => {
        if (ino === currentInoRef.current) return false;
        generationRef.current += 1;
        if (options.history !== 'none') {
            // Keep the entry we are leaving as the plain current directory,
            // then add the destination as a new browser-history entry.
            const currentDirToken = getDirTokenFromUrl() ?? (currentInoRef.current > 1 ? String(currentInoRef.current) : null);
            const currentUrl = getDirectoryUrl(currentDirToken);
            setHistoryUrl('replaceState', window.history.state, currentUrl);
            const dirToken = options.dirToken !== undefined ? options.dirToken : ino <= 1 ? null : String(ino);
            setHistoryUrl('pushState', getFolderHistoryState(ino), getDirectoryUrl(dirToken, currentUrl));
        }
        currentInoRef.current = ino;
        setCurrentIno(ino);
        setPathStack((prev) => {
            const index = prev.findIndex((crumb) => crumb.id === ino);
            return index !== -1 ? prev.slice(0, index + 1) : [...prev, { id: ino, name }];
        });
        return true;
    });

    /** The parent folder, as a new history entry (Alt+↑). True when it moved here (not through the history). */
    const up = useEventCallback((): boolean => {
        if (pathStack.length <= 1) return false;
        const parent = pathStack[pathStack.length - 2];
        return navigate(parent.id, parent.name, { dirToken: parent.id <= 1 ? null : String(parent.id) });
    });

    /** The parent folder: Back, when the entry on top is this folder's (the restore then moves). True when it moved here. */
    const back = useEventCallback((): boolean => {
        if (pathStack.length <= 1) return false;
        if (getExplorerFolderHistoryEntry()?.ino === currentInoRef.current) {
            window.history.back();
            return false;
        }
        return up();
    });

    /** The breadcrumbs to `ino`, read from the server one parent at a time. */
    const crumbsTo = useEventCallback(async (ino: number): Promise<Crumb[]> => {
        if (ino <= 1) return [root];
        const chain: Crumb[] = [];
        const seen = new Set<number>();
        let cursor = ino;
        while (cursor > 1 && !seen.has(cursor)) {
            seen.add(cursor);
            const resp = await apiClient.get(api.fs(`metadata/${cursor}`));
            const inode = resp.data as Inode;
            chain.push({ id: inode.id, name: inode.name || `#${inode.id}` });
            cursor = inode.parent_id;
        }
        return [root, ...chain.reverse()];
    });

    return {
        currentIno,
        pathStack,
        currentInoRef,
        show,
        navigate,
        back,
        up,
        crumbsTo,
        /** The restore generation; a restore holds the number it started with. */
        generation: () => generationRef.current,
        nextGeneration: () => ++generationRef.current,
    };
};
