import { useRef } from 'react';
import { apiClient, isApiError, apiUrl, routes } from '../../../lib/api';
import type { Inode } from '../../../types';
import useEventCallback from '../../../hooks/useEventCallback';
import { useFsWatcher, type FsEvent } from '../../../hooks/useFsWatcher';
import { bumpThumbnailNonce } from '../../../hooks/useThumbnailNonce';

/** How long an upload's own create/modify events are ignored: the upload already put the row in. */
const RECENT_UPLOAD_MS = 5000;

/**
 * What a batch of file-system events does to the open folder: rows to read
 * again, rows gone, thumbnails written. An upload's own create and modify
 * events are skipped (`recentlyUploaded`), since the upload put the row in.
 */
export const fsEventTargets = (events: FsEvent[], recentlyUploaded: ReadonlySet<number>) => {
    const refresh = new Set<number>();
    const remove = new Set<number>();
    const thumbnails = new Set<number>();
    for (const event of events) {
        if (typeof event.ino !== 'number') continue;
        switch (event.type) {
            case 'file_deleted':
            case 'directory_deleted':
                remove.add(event.ino);
                break;
            case 'renamed':
                refresh.add(event.ino);
                break;
            case 'file_created':
            case 'directory_created':
            case 'file_modified':
            case 'acl_updated':
            case 'attributes_changed':
                // The thumbnail worker emits `attributes_changed` once it has
                // written a thumbnail. The inode itself is unchanged, so only
                // the nonce can make the <img> ask again.
                if (event.type === 'attributes_changed') thumbnails.add(event.ino);
                if (!recentlyUploaded.has(event.ino)) refresh.add(event.ino);
                break;
            default:
        }
    }
    return { refresh, remove, thumbnails };
};

/**
 * Past this many rows to read again in one batch of events (a copy of a
 * thousand files into the open folder), the folder is read afresh instead:
 * one listing rather than a request per row (explorer-huge-folders-2026-12-11.md).
 */
const LIVE_REFRESH_MAX = 50;

/**
 * Whether an event moves the open folder from under the explorer: it, or a folder above it (`shown`, the
 * breadcrumbs' folders), was renamed or moved, deleted, or its access changed (live-sync B1,
 * code-leftovers-2026-12-20.md L8). The breadcrumbs then name it as it was, or a folder no longer there.
 */
export const movesShownFolder = (event: FsEvent, shown: ReadonlySet<number>) =>
    typeof event.ino === 'number'
    && shown.has(event.ino)
    && (event.type === 'renamed' || event.type === 'directory_deleted' || event.type === 'acl_updated');

interface LiveInodeSyncOptions {
    currentIno: number;
    /** False while the page is hidden: the event stream closes. */
    enabled: boolean;
    /** The open folder's rows (`useDirectoryListing`): rows read again, rows gone, each batch in one pass. */
    rows: {
        upsert: (inodes: readonly Inode[]) => boolean[];
        remove: (inos: ReadonlySet<number>) => void;
    };
    /** A file left the folder or was deleted: whoever holds it (selection, preview) lets go. */
    onGone: (ino: number) => void;
    /** A file was read again; `here` says whether it is still in the open folder. */
    onChanged: (inode: Inode, here: boolean) => void;
    /** Read the folder afresh: the event stream came back after a drop (the events in between are lost), or too many rows changed at once. */
    reload: () => void;
    /** The open folder and the folders above it (the breadcrumbs' ids, the root's left out). */
    shown: ReadonlySet<number>;
    /** One of `shown` was renamed, moved, deleted or its access changed (`movesShownFolder`). */
    onShownFolderChanged: () => void;
}

/**
 * The open folder kept in step with the server: file-system events remove
 * rows and read rows again, and uploads put their rows in as they finish.
 */
export const useLiveInodeSync = ({ currentIno, enabled, rows, onGone, onChanged, reload, shown, onShownFolderChanged }: LiveInodeSyncOptions) => {
    const recentlyUploadedRef = useRef<Set<number>>(new Set());

    const remove = useEventCallback((inos: ReadonlySet<number>) => {
        rows.remove(inos);
        inos.forEach((ino) => onGone(ino));
    });

    /** Rows as the server now has them: replaced (or added) in the open folder, dropped if they moved out. */
    const upsert = useEventCallback((inodes: readonly Inode[]) => {
        const here = rows.upsert(inodes);
        inodes.forEach((inode, index) => onChanged(inode, here[index]));
    });

    /** Read rows again, and apply what came back in one pass. */
    const refreshAll = useEventCallback(async (inos: readonly number[]) => {
        const results = await Promise.all(inos.map(async (ino) => {
            try {
                const resp = await apiClient.get<Inode>(apiUrl(routes.metadata, { ino }));
                return { ino, inode: resp.data };
            } catch (err) {
                if (isApiError(err) && err.status === 404) return { ino, gone: true };
                console.warn('Failed to refresh inode metadata:', err);
                return { ino };
            }
        }));
        const read: Inode[] = [];
        const gone = new Set<number>();
        for (const result of results) {
            if (result.inode) read.push(result.inode);
            else if (result.gone) gone.add(result.ino);
        }
        remove(gone);
        upsert(read);
    });

    const refresh = useEventCallback((ino: number) => refreshAll([ino]));

    /** An upload's row: in now, and its own events skipped for a while. */
    const putUploaded = useEventCallback((inode: Inode) => {
        const uploaded = recentlyUploadedRef.current;
        uploaded.add(inode.id);
        window.setTimeout(() => uploaded.delete(inode.id), RECENT_UPLOAD_MS);
        upsert([inode]);
    });

    const handleEvents = useEventCallback((events: FsEvent[]) => {
        if (events.some((event) => movesShownFolder(event, shown))) onShownFolderChanged();
        const targets = fsEventTargets(events, recentlyUploadedRef.current);
        targets.thumbnails.forEach((ino) => bumpThumbnailNonce(ino));
        remove(targets.remove);
        if (targets.refresh.size > LIVE_REFRESH_MAX) {
            reload();
            return;
        }
        if (targets.refresh.size > 0) void refreshAll([...targets.refresh]);
    });

    const concernsShown = useEventCallback((event: FsEvent) => movesShownFolder(event, shown));
    useFsWatcher(currentIno, handleEvents, enabled, () => {
        reload();
        // What was missed may have moved the open folder too.
        onShownFolderChanged();
    }, concernsShown);

    return { putUploaded, refresh };
};
