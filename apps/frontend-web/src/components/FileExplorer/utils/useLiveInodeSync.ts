import { useRef } from 'react';
import { api, apiClient, isApiError } from '../../../lib/api';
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

interface LiveInodeSyncOptions {
    currentIno: number;
    /** False while the page is hidden: the event stream closes. */
    enabled: boolean;
    setFiles: React.Dispatch<React.SetStateAction<Inode[]>>;
    /** A file left the folder or was deleted: whoever holds it (selection, preview) lets go. */
    onGone: (ino: number) => void;
    /** A file was read again; `here` says whether it is still in the open folder. */
    onChanged: (inode: Inode, here: boolean) => void;
    /** The event stream came back after a drop: the events in between are lost, so the folder is read afresh. */
    reload: () => void;
}

/**
 * The open folder kept in step with the server: file-system events remove
 * rows and read rows again, and uploads put their rows in as they finish.
 */
export const useLiveInodeSync = ({ currentIno, enabled, setFiles, onGone, onChanged, reload }: LiveInodeSyncOptions) => {
    const recentlyUploadedRef = useRef<Set<number>>(new Set());

    const remove = useEventCallback((ino: number) => {
        setFiles((prev) => prev.filter((file) => file.id !== ino));
        onGone(ino);
    });

    /** A row as the server now has it: replaced (or added) in the open folder, dropped if it moved out. */
    const upsert = useEventCallback((inode: Inode) => {
        const here = inode.parent_id === currentIno;
        setFiles((prev) => {
            const others = prev.filter((file) => file.id !== inode.id && (!here || file.name !== inode.name));
            return here ? [...others, inode] : others;
        });
        onChanged(inode, here);
    });

    const refresh = useEventCallback(async (ino: number) => {
        try {
            const resp = await apiClient.get(api.fs(`metadata/${ino}`));
            upsert(resp.data as Inode);
        } catch (err) {
            if (isApiError(err) && err.status === 404) {
                remove(ino);
                return;
            }
            console.warn('Failed to refresh inode metadata:', err);
        }
    });

    /** An upload's row: in now, and its own events skipped for a while. */
    const putUploaded = useEventCallback((inode: Inode) => {
        const uploaded = recentlyUploadedRef.current;
        uploaded.add(inode.id);
        window.setTimeout(() => uploaded.delete(inode.id), RECENT_UPLOAD_MS);
        upsert(inode);
    });

    const handleEvents = useEventCallback((events: FsEvent[]) => {
        const targets = fsEventTargets(events, recentlyUploadedRef.current);
        targets.thumbnails.forEach((ino) => bumpThumbnailNonce(ino));
        targets.remove.forEach((ino) => remove(ino));
        targets.refresh.forEach((ino) => { void refresh(ino); });
    });

    useFsWatcher(currentIno, handleEvents, enabled, reload);

    return { putUploaded, refresh };
};
