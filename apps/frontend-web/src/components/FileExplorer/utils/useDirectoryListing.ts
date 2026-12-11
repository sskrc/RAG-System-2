import { useCallback, useEffect, useRef, useState } from 'react';
import { apiClient, apiUrl, routes } from '../../../lib/api';
import type { Inode } from '../../../types';
import useEventCallback from '../../../hooks/useEventCallback';

export interface ReloadOptions {
    /**
     * Keep the list on screen and swap it once, when every row has arrived
     * (the tab regained focus, a paste finished). A first load shows the
     * rows as they stream in instead.
     */
    silent?: boolean;
}

/**
 * Up to this many rows, a first load shows what has arrived once per
 * animation frame. Past it, every update copies and sorts the whole folder
 * again, so it shows them at most every `LARGE_FLUSH_MS`
 * (explorer-huge-folders-2026-12-11.md).
 */
const FRAME_FLUSH_ROWS = 2_000;
const LARGE_FLUSH_MS = 300;
/** Rows per page of the JSON read a broken stream falls back to. */
const CHILDREN_PAGE_SIZE = 5_000;

/** `rows` with the folder sizes of `sizes` put in (the same array when none changes). */
export const withSizes = (rows: Inode[], sizes: ReadonlyMap<number, number>): Inode[] => {
    let changed = false;
    const next = rows.map((row) => {
        const size = sizes.get(row.id);
        if (size === undefined || size === row.size) return row;
        changed = true;
        return { ...row, size };
    });
    return changed ? next : rows;
};

/**
 * The whole folder as JSON, page by page (X-Has-More / X-Next-Offset). One
 * request used to stop at the server's 10,000 and nothing read the headers,
 * so a larger folder was cut short without a word.
 */
const readAllChildren = async (ino: number, current: () => boolean): Promise<Inode[] | null> => {
    const rows = new Map<number, Inode>();
    let offset = 0;
    for (;;) {
        const res = await apiClient.get<Inode[]>(apiUrl(routes.children, { ino }), {
            params: { offset, limit: CHILDREN_PAGE_SIZE },
        });
        if (!current()) return null;
        for (const row of res.data) rows.set(row.id, row);
        const next = Number(res.headers['x-next-offset']);
        if (String(res.headers['x-has-more']) !== 'true' || !Number.isFinite(next) || next <= offset) break;
        offset = next;
    }
    return [...rows.values()];
};

/**
 * The open folder's rows, and the only place that writes them
 * (frontend-structure-followups-2026-10-15.md 段 B1): reading the folder,
 * and the edits the live events and uploads make (`upsert`, `remove`). The
 * rows are kept as the server sent them; the screen's order is
 * `sortExplorerFiles`.
 *
 * The folder is read when `currentIno` changes. The stream sends the rows,
 * `listed`, the folders' sizes (`sizes`, which can take long at the root)
 * and `end`; on a first load `sizesPending` is true while sizes may still
 * come, and a folder row says 0 until its own does. A silent reload keeps
 * the folders' sizes on screen until their new ones come. A read whose stream breaks before `listed`
 * asks for the whole folder as JSON: the rows that did arrive are not the
 * folder, and a large one stayed on screen with rows missing. One that
 * breaks after it keeps its rows and the sizes it has.
 *
 * `null`: no folder yet (a URL restore is resolving the one to show). The
 * list stays empty and loading; nothing is read.
 */
export const useDirectoryListing = (currentIno: number | null) => {
    const [files, setFiles] = useState<Inode[]>([]);
    const [loading, setLoading] = useState(true);
    // A first load (and only it) shows "…" for the folders until their sizes
    // come; a silent one keeps the sizes on screen meanwhile.
    const [sizesPending, setSizesPending] = useState(currentIno !== null);
    // Another folder: the rows go at once, in this render, and the effect
    // below starts reading it.
    const [listedIno, setListedIno] = useState(currentIno);
    if (listedIno !== currentIno) {
        setListedIno(currentIno);
        setFiles([]);
        setLoading(true);
        setSizesPending(currentIno !== null);
    }
    const streamRef = useRef<EventSource | null>(null);
    // The pending screen update of the read in progress, to cancel.
    const flushRef = useRef<(() => void) | null>(null);
    // Each read's number: what an older read finds later is not applied.
    const readRef = useRef(0);
    // A read whose rows are not on screen yet, and whether a silent reload
    // was asked for meanwhile. That reload waits for the rows instead of
    // cutting the read short: a burst of changes asks every 300 ms, and a
    // large folder restarted that often never reached the screen (and a
    // first load cut short stayed loading).
    const rowsPendingRef = useRef(false);
    const againRef = useRef(false);
    const currentInoRef = useRef<number | null>(currentIno);

    const stop = useCallback(() => {
        streamRef.current?.close();
        streamRef.current = null;
        flushRef.current?.();
        flushRef.current = null;
    }, []);

    /** Stream folder `ino`'s rows (the caller has emptied the list for a first load). */
    const stream = useCallback((ino: number, firstSilent: boolean) => {
        /** One read; a silent reload asked for during it runs once its rows are on screen. */
        function read(silent: boolean) {
            stop();
            rowsPendingRef.current = true;
            const readId = ++readRef.current;
            const current = () => readRef.current === readId;

            const received: Inode[] = [];
            let listed = false;
            // Sizes that came and are not on screen yet.
            const sizes = new Map<number, number>();
            const source = new EventSource(apiUrl(routes.childrenEvents, { ino }), { withCredentials: true });
            streamRef.current = source;

            // Rows and sizes arrive one message at a time; re-rendering per
            // message is O(N^2) for a large folder (5,000 files froze the tab).
            const flush = () => {
                flushRef.current = null;
                if (!current()) return;
                if (!listed) {
                    setFiles([...received]);
                    return;
                }
                if (sizes.size === 0) return;
                const batch = new Map(sizes);
                sizes.clear();
                setFiles((rows) => withSizes(rows, batch));
            };
            const schedule = () => {
                if (flushRef.current !== null) return;
                if (received.length <= FRAME_FLUSH_ROWS || listed) {
                    const frame = requestAnimationFrame(flush);
                    flushRef.current = () => cancelAnimationFrame(frame);
                } else {
                    const timer = window.setTimeout(flush, LARGE_FLUSH_MS);
                    flushRef.current = () => window.clearTimeout(timer);
                }
            };
            const cancelFlush = () => {
                flushRef.current?.();
                flushRef.current = null;
            };

            /**
             * Every row is here: on screen at once, the loading state over.
             * `sized`: the rows carry their folders' sizes (the JSON read).
             */
            const showRows = (rows: Inode[], sized: boolean) => {
                if (!current()) return;
                cancelFlush();
                if (silent && !sized) {
                    // The folders keep the sizes on screen until their new ones
                    // come, rather than reading 0 on every refocus.
                    setFiles((previous) => {
                        const shown = new Map(previous.filter((row) => row.kind === 'Directory').map((row) => [row.id, row.size]));
                        return withSizes(rows, shown);
                    });
                } else {
                    setFiles(rows);
                }
                rowsSettled();
            };

            /** No more rows will come: loading is over, and a reload asked for meanwhile runs now. */
            const rowsSettled = () => {
                rowsPendingRef.current = false;
                setLoading(false);
                if (againRef.current) {
                    againRef.current = false;
                    read(true);
                }
            };

            /** The read is over: what sizes came are on screen, no more will. */
            const close = () => {
                source.close();
                if (streamRef.current === source) streamRef.current = null;
                if (!current()) return;
                cancelFlush();
                if (sizes.size > 0) {
                    const batch = new Map(sizes);
                    sizes.clear();
                    setFiles((rows) => withSizes(rows, batch));
                }
                setSizesPending(false);
            };

            source.onmessage = (event) => {
                try {
                    received.push(JSON.parse(event.data) as Inode);
                } catch (error) {
                    console.error('Failed to parse a folder row:', error);
                    return;
                }
                if (!silent) schedule();
            };

            source.addEventListener('listed', () => {
                listed = true;
                showRows([...received], false);
            });

            source.addEventListener('sizes', (event) => {
                let counted: Record<string, number>;
                try {
                    counted = JSON.parse((event as MessageEvent<string>).data) as Record<string, number>;
                } catch (error) {
                    console.error('Failed to parse folder sizes:', error);
                    return;
                }
                for (const [ino, size] of Object.entries(counted)) sizes.set(Number(ino), size);
                schedule();
            });

            source.addEventListener('end', close);

            source.onerror = () => {
                if (listed) {
                    close();
                    return;
                }
                source.close();
                if (streamRef.current === source) streamRef.current = null;
                if (!current()) return;
                cancelFlush();
                void readAllChildren(ino, current)
                    .then((rows) => {
                        if (rows === null) return;
                        showRows(rows, true);
                        setSizesPending(false);
                    })
                    .catch((error: unknown) => {
                        // A silent reload keeps what is on screen; a first load
                        // shows what arrived rather than nothing.
                        console.error('Failed to read the folder:', error);
                        if (!current()) return;
                        setSizesPending(false);
                        if (silent) rowsSettled();
                        else showRows([...received], false);
                    });
            };
        }
        read(firstSilent);
    }, [stop]);

    useEffect(() => {
        currentInoRef.current = currentIno;
        if (currentIno === null) return undefined;
        againRef.current = false;
        stream(currentIno, false);
        return stop;
    }, [currentIno, stream, stop]);

    /** Read the open folder again. */
    const reload = useEventCallback((options: ReloadOptions = {}) => {
        const silent = options.silent ?? false;
        const ino = currentInoRef.current;
        if (ino === null) return;
        if (silent && rowsPendingRef.current) {
            againRef.current = true;
            return;
        }
        againRef.current = false;
        if (!silent) {
            setFiles([]);
            setLoading(true);
            setSizesPending(true);
        }
        stream(ino, silent);
    });

    /**
     * Rows as the server has them now: each replaced (or added) in the open
     * folder, or dropped when it moved out. One pass over the folder for
     * the whole batch. Whether each is in the open folder.
     */
    const upsert = useEventCallback((inodes: readonly Inode[]): boolean[] => {
        const folder = currentInoRef.current;
        const here = inodes.map((inode) => inode.parent_id === folder);
        if (inodes.length === 0) return here;
        const ids = new Set(inodes.map((inode) => inode.id));
        // A row of the same name is the one an incoming row replaces.
        const names = new Set(inodes.filter((_, index) => here[index]).map((inode) => inode.name));
        const added = inodes.filter((_, index) => here[index]);
        setFiles((rows) => [...rows.filter((row) => !ids.has(row.id) && !names.has(row.name)), ...added]);
        return here;
    });

    /** Rows that are gone, in one pass. */
    const remove = useEventCallback((inos: ReadonlySet<number>) => {
        if (inos.size === 0) return;
        setFiles((rows) => rows.filter((row) => !inos.has(row.id)));
    });

    return { files, loading, sizesPending, reload, upsert, remove };
};
