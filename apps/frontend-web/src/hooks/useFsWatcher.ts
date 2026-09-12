import { useEffect, useRef } from 'react';
import { api } from '../lib/api';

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

export const useFsWatcher = (currentIno: number, onEvent: (events: FsEvent[]) => void, enabled = true) => {
    const timerRef = useRef<NodeJS.Timeout | null>(null);
    const onEventRef = useRef(onEvent);
    const currentInoRef = useRef(currentIno);
    const pendingEventsRef = useRef<FsEvent[]>([]);
    const eventSourceRef = useRef<EventSource | null>(null);

    const closeEventSource = () => {
        if (!eventSourceRef.current) return;
        eventSourceRef.current.close();
        eventSourceRef.current = null;
    };

    const flushPendingEvents = () => {
        if (timerRef.current) {
            clearTimeout(timerRef.current);
            timerRef.current = null;
        }

        const events = pendingEventsRef.current;
        pendingEventsRef.current = [];
        if (events.length > 0) {
            onEventRef.current(events);
        }
    };

    useEffect(() => {
        onEventRef.current = onEvent;
        currentInoRef.current = currentIno;
        if (timerRef.current) {
            clearTimeout(timerRef.current);
            timerRef.current = null;
            pendingEventsRef.current = [];
        }
    }, [currentIno, onEvent]);

    useEffect(() => {
        if (!enabled) {
            closeEventSource();
            if (timerRef.current) {
                clearTimeout(timerRef.current);
                timerRef.current = null;
            }
            pendingEventsRef.current = [];
            return;
        }

        const eventSource = new EventSource(api.fs('fs/events'), { withCredentials: true });
        eventSourceRef.current = eventSource;

        eventSource.onmessage = (e) => {
            try {
                const event: FsEvent = JSON.parse(e.data);
                const ino = currentInoRef.current;

                // Refresh if the event affects the current directory
                const isAffected =
                    event.parent_ino === ino ||
                    event.old_parent_ino === ino ||
                    event.new_parent_ino === ino ||
                    (event.type === 'file_modified' && event.ino === ino) ||
                    ((event.type === 'acl_updated' || event.type === 'attributes_changed') &&
                        (event.ino === ino || event.parent_ino === ino));

                if (isAffected) {
                    pendingEventsRef.current.push(event);
                    if (timerRef.current) clearTimeout(timerRef.current);
                    timerRef.current = setTimeout(() => {
                        flushPendingEvents();
                    }, 300);
                }
            } catch (err) {
                console.error('Failed to parse FS event:', err);
            }
        };

        eventSource.onerror = (err) => {
            if (!enabled) return;
            console.error('SSE Error:', err);
        };

        return () => {
            if (eventSourceRef.current === eventSource) {
                eventSourceRef.current = null;
            }
            eventSource.close();
            if (timerRef.current) clearTimeout(timerRef.current);
            pendingEventsRef.current = [];
        };
    }, [enabled]);
};
