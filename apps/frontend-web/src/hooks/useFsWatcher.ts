import { useEffect, useRef } from 'react';
import { apiUrl, routes } from '../lib/api';
import { useReconnectingEventSource } from './useReconnectingEventSource';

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
 * lost, so `onResync` runs when a connection opens again after a drop: the
 * caller reads the folder afresh.
 */
export const useFsWatcher = (
    currentIno: number,
    onEvent: (events: FsEvent[]) => void,
    enabled = true,
    onResync?: () => void,
) => {
    const timerRef = useRef<number | null>(null);
    const pendingRef = useRef<FsEvent[]>([]);
    const droppedRef = useRef(false);

    const cancelBatch = () => {
        if (timerRef.current !== null) window.clearTimeout(timerRef.current);
        timerRef.current = null;
        pendingRef.current = [];
    };

    useEffect(() => cancelBatch, [currentIno, enabled]);

    useReconnectingEventSource({
        url: () => apiUrl(routes.fsEvents),
        enabled,
        onMessage: (message) => {
            let event: FsEvent;
            try {
                event = JSON.parse(message.data) as FsEvent;
            } catch (err) {
                console.error('Failed to parse FS event:', err);
                return;
            }
            if (!affectsFolder(event, currentIno)) return;
            pendingRef.current.push(event);
            if (timerRef.current !== null) window.clearTimeout(timerRef.current);
            timerRef.current = window.setTimeout(() => {
                timerRef.current = null;
                const events = pendingRef.current;
                pendingRef.current = [];
                if (events.length > 0) onEvent(events);
            }, 300);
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
