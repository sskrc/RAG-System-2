import { useEffect, useRef, useState } from 'react';
import { apiUrl, routes } from '../lib/api';
import { useReconnectingEventSource } from './useReconnectingEventSource';
import { EventBatch } from '../utils/eventBatch';

export interface FsEvent {
    type: 'file_created' | 'file_deleted' | 'file_modified' | 'directory_created' | 'directory_deleted' | 'renamed' | 'acl_updated' | 'attributes_changed';
    ino?: number;
    parent_ino?: number;
    name?: string;
    old_parent_ino?: number;
    new_parent_ino?: number;
    old_name?: string;
    new_name?: string;
}

/** Whether an event concerns the folder `ino`: its rows, or the folder itself. */
export const affectsFolder = (event: FsEvent, ino: number) =>
    event.parent_ino === ino
    || event.old_parent_ino === ino
    || event.new_parent_ino === ino
    || (event.type === 'file_modified' && event.ino === ino)
    || ((event.type === 'acl_updated' || event.type === 'attributes_changed') && (event.ino === ino || event.parent_ino === ino));

/**
 * The server's file-system events that concern the folder `currentIno`,
 * gathered for 300 ms and handed to `onEvent` as one batch. Moving to
 * another folder drops a batch still gathering for the old one.
 *
 * A dropped stream comes back (it used to stay down after an HTTP error
 * until the page was reloaded, AR-91). Events sent while it was down are
 * lost, so `onResync` runs when a connection opens again after a drop, and
 * when the server says it fell behind (`{"type":"resync"}`): the caller reads
 * the folder afresh. A tab hidden for a while closes the stream and opens it
 * again when shown, the same as a drop (`releaseWhileHidden`).
 */
export const useFsWatcher = (
    currentIno: number,
    onEvent: (events: FsEvent[]) => void,
    enabled = true,
    onResync?: () => void,
) => {
    const [batch] = useState(() => new EventBatch<FsEvent>());
    const droppedRef = useRef(false);

    useEffect(() => () => batch.cancel(), [batch, currentIno, enabled]);

    useReconnectingEventSource({
        url: () => apiUrl(routes.fsEvents),
        enabled,
        // A hidden tab gives its connection back and reads the folder again when shown (editor-open-speed-2026-12-15.md S1).
        releaseWhenHidden: true,
        onMessage: (message) => {
            let event: FsEvent | { type: 'resync' };
            try {
                event = JSON.parse(message.data) as FsEvent | { type: 'resync' };
            } catch (err) {
                console.error('Failed to parse FS event:', err);
                return;
            }
            // The server fell behind and lost some: the folder is read again (live-sync-photos-2026-12-15.md P1).
            if (event.type === 'resync') {
                onResync?.();
                return;
            }
            if (!affectsFolder(event, currentIno)) return;
            batch.add(event, onEvent);
        },
        onOpen: () => {
            if (!droppedRef.current) return;
            droppedRef.current = false;
            onResync?.();
        },
        onDisconnect: () => {
            droppedRef.current = true;
        },
    });
};
