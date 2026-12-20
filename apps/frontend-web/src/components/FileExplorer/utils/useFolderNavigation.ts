import { useRef, useState } from 'react';
import { apiClient, apiUrl, isApiError, routes } from '../../../lib/api';
import type { Inode } from '../../../types';
import useEventCallback from '../../../hooks/useEventCallback';
import { goBack, pushEntry, replaceEntry } from '../../../router';
import {
    folderEntryPatch,
    getDirTokenFromUrl,
    getDirectoryUrl,
    getExplorerFolderHistoryEntry,
    getFileUuidFromUrl,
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
 *
 * `pending`: a URL restore has not yet said which folder to show. The page
 * opened with `?dir=` / `?file=` starts pending, so the root is not listed
 * under the other folder's URL while the token resolves (Issue #22,
 * github-issues-19-30-2026-12-04.md). `show` and `navigate` end it.
 */
export const useFolderNavigation = (rootName: string) => {
    const root: Crumb = { id: 1, name: rootName };
    const [currentIno, setCurrentIno] = useState(1);
    const [pathStack, setPathStack] = useState<Crumb[]>([root]);
    const [pending, setPending] = useState(() => Boolean(getDirTokenFromUrl() || getFileUuidFromUrl()));
    // The folder shown, for code that reads it after an await.
    const currentInoRef = useRef(1);
    const generationRef = useRef(0);

    /** Show `ino` with these breadcrumbs (a URL restore: the history is already there). */
    const show = useEventCallback((ino: number, crumbs: Crumb[]) => {
        currentInoRef.current = ino;
        setCurrentIno(ino);
        setPathStack(crumbs);
        setPending(false);
    });

    /** A restore is resolving another folder: hold the listing until `show`. */
    const hold = useEventCallback(() => {
        setPending(true);
    });

    /** Enter `ino`. False when it is the folder already shown. */
    const navigate = useEventCallback((ino: number, name: string, options: FolderNavigateOptions = {}): boolean => {
        if (ino === currentInoRef.current && !pending) return false;
        generationRef.current += 1;
        if (options.history !== 'none') {
            // Keep the entry we are leaving as the plain current directory,
            // then add the destination as a new browser-history entry.
            const currentDirToken = getDirTokenFromUrl() ?? (currentInoRef.current > 1 ? String(currentInoRef.current) : null);
            const leaving = getDirectoryUrl(currentDirToken);
            replaceEntry(leaving);
            const dirToken = options.dirToken !== undefined ? options.dirToken : ino <= 1 ? null : String(ino);
            pushEntry(getDirectoryUrl(dirToken, leaving), folderEntryPatch(ino));
        }
        currentInoRef.current = ino;
        setCurrentIno(ino);
        setPending(false);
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
            goBack();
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
            const resp = await apiClient.get(apiUrl(routes.metadata, { ino: cursor }));
            const inode = resp.data as Inode;
            chain.push({ id: inode.id, name: inode.name || `#${inode.id}` });
            cursor = inode.parent_id;
        }
        return [root, ...chain.reverse()];
    });

    /**
     * The folder shown, or a folder above it, was renamed or moved, deleted or put out of sight on another screen
     * (live-sync B1, code-leftovers-2026-12-20.md L8). Still there: its breadcrumbs are read again. Gone or out
     * of sight: the explorer moves up to the nearest folder of the old breadcrumbs it can still open. A move made
     * meanwhile wins. A failure that is not the folder's being gone (the network) leaves things as they are.
     */
    const followShownFolder = useEventCallback(async (): Promise<void> => {
        const generation = generationRef.current;
        const ino = currentInoRef.current;
        const stack = pathStack;
        const moved = () => generation !== generationRef.current || ino !== currentInoRef.current;
        const gone = (error: unknown) => isApiError(error) && (error.status === 404 || error.status === 403);
        const read = async (at: number): Promise<Inode | 'gone' | null> => {
            try {
                return (await apiClient.get<Inode>(apiUrl(routes.metadata, { ino: at }))).data;
            } catch (error) {
                return gone(error) ? 'gone' : null;
            }
        };
        if (ino <= 1) return;
        const here = await read(ino);
        if (here === null || moved()) return;
        if (here !== 'gone') {
            // Its name and place now; a folder above it that cannot be read keeps the old crumbs.
            const crumbs = await crumbsTo(ino).catch(() => null);
            if (moved()) return;
            setPathStack(crumbs ?? stack.map((crumb) => (crumb.id === ino ? { id: ino, name: here.name || crumb.name } : crumb)));
            return;
        }
        for (let index = stack.length - 2; index >= 0; index -= 1) {
            const candidate = stack[index];
            const there = candidate.id <= 1 ? { name: candidate.name } : await read(candidate.id);
            if (moved()) return;
            if (there === null) return;
            if (there === 'gone') continue;
            navigate(candidate.id, there.name || candidate.name);
            return;
        }
    });

    return {
        currentIno,
        pathStack,
        pending,
        currentInoRef,
        show,
        hold,
        navigate,
        back,
        up,
        crumbsTo,
        followShownFolder,
        /** The restore generation; a restore holds the number it started with. */
        generation: () => generationRef.current,
        nextGeneration: () => ++generationRef.current,
    };
};
