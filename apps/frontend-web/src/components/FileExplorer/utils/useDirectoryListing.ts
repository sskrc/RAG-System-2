import { useCallback, useEffect, useRef, useState } from 'react';
import { apiClient, apiUrl, routes } from '../../../lib/api';
import type { Inode } from '../../../types';
import useEventCallback from '../../../hooks/useEventCallback';

export interface ReloadOptions {
    /**
     * Keep the list on screen and swap it once, when the whole folder has
     * arrived (the tab regained focus, a paste finished). A first load shows
     * the rows as they stream in instead.
     */
    silent?: boolean;
}

/**
 * The open folder's rows, and the only place that writes them
 * (frontend-structure-followups-2026-10-15.md 段 B1): reading the folder,
 * and the edits the live events and uploads make (`upsert`, `remove`). The
 * rows are kept as the server sent them; the screen's order is
 * `sortExplorerFiles`.
 *
 * The folder is read when `currentIno` changes. A read whose stream breaks
 * before its `end` asks for the whole folder as JSON: the rows that did
 * arrive are not the folder, and a large one stayed on screen with rows
 * missing.
 *
 * `null`: no folder yet (a URL restore is resolving the one to show). The
 * list stays empty and loading; nothing is read.
 */
export const useDirectoryListing = (currentIno: number | null) => {
    const [files, setFiles] = useState<Inode[]>([]);
    const [loading, setLoading] = useState(true);
    // Another folder: the rows go at once, in this render, and the effect
    // below starts reading it.
    const [listedIno, setListedIno] = useState(currentIno);
    if (listedIno !== currentIno) {
        setListedIno(currentIno);
        setFiles([]);
        setLoading(true);
    }
    const streamRef = useRef<EventSource | null>(null);
    const frameRef = useRef<number | null>(null);
    // Each read's number: what an older read finds later is not applied.
    const readRef = useRef(0);
    const currentInoRef = useRef<number | null>(currentIno);

    const stop = useCallback(() => {
        streamRef.current?.close();
        streamRef.current = null;
        if (frameRef.current !== null) {
            cancelAnimationFrame(frameRef.current);
            frameRef.current = null;
        }
    }, []);

    /** Stream folder `ino`'s rows (the caller has emptied the list for a first load). */
    const stream = useCallback((ino: number, silent: boolean) => {
        stop();
        const readId = ++readRef.current;
        const current = () => readRef.current === readId;

        const received: Inode[] = [];
        const source = new EventSource(apiUrl(routes.childrenEvents, { ino }), { withCredentials: true });
        streamRef.current = source;

        // One row per message. Re-rendering per row is O(N^2) for a large
        // folder (5,000 files froze the tab): a first load shows what has
        // arrived once per animation frame.
        const show = () => {
            frameRef.current = null;
            if (!current()) return;
            setFiles([...received]);
        };

        const finish = (rows: Inode[]) => {
            if (!current()) return;
            if (frameRef.current !== null) {
                cancelAnimationFrame(frameRef.current);
                frameRef.current = null;
            }
            setFiles(rows);
            if (!silent) setLoading(false);
        };

        source.onmessage = (event) => {
            try {
                received.push(JSON.parse(event.data) as Inode);
            } catch (error) {
                console.error('Failed to parse a folder row:', error);
                return;
            }
            if (!silent && frameRef.current === null) frameRef.current = requestAnimationFrame(show);
        };

        source.addEventListener('end', () => {
            source.close();
            if (streamRef.current === source) streamRef.current = null;
            finish([...received]);
        });

        source.onerror = () => {
            source.close();
            if (streamRef.current === source) streamRef.current = null;
            if (!current()) return;
            void apiClient
                .get<Inode[]>(apiUrl(routes.children, { ino }))
                .then(({ data }) => finish(data))
                .catch((error: unknown) => {
                    // A silent reload keeps what is on screen; a first load
                    // shows what arrived rather than nothing.
                    console.error('Failed to read the folder:', error);
                    if (!silent) finish([...received]);
                });
        };
    }, [stop]);

    useEffect(() => {
        currentInoRef.current = currentIno;
        if (currentIno === null) return undefined;
        stream(currentIno, false);
        return stop;
    }, [currentIno, stream, stop]);

    /** Read the open folder again. */
    const reload = useEventCallback((options: ReloadOptions = {}) => {
        const silent = options.silent ?? false;
        const ino = currentInoRef.current;
        if (ino === null) return;
        if (!silent) {
            setFiles([]);
            setLoading(true);
        }
        stream(ino, silent);
    });

    /**
     * A row as the server has it now: replaced (or added) in the open
     * folder, or dropped when it moved out. Whether it is in the open folder.
     */
    const upsert = useEventCallback((inode: Inode) => {
        const here = inode.parent_id === currentInoRef.current;
        setFiles((rows) => {
            const others = rows.filter((row) => row.id !== inode.id && (!here || row.name !== inode.name));
            return here ? [...others, inode] : others;
        });
        return here;
    });

    /** A row that is gone. */
    const remove = useEventCallback((ino: number) => {
        setFiles((rows) => rows.filter((row) => row.id !== ino));
    });

    return { files, loading, reload, upsert, remove };
};
