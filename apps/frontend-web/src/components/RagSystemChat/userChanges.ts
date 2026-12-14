import { apiUrl, routes } from '../../lib/api';
import { reconnectDelayMs } from '../../hooks/useReconnectingEventSource';
import type { ChatChange, ChatChangeKind, ChatChangeListener } from '../../chat/chatTransport';

/**
 * `GET /api/fs/user/events` (the server's `user_events.rs`): what changed of the user's own, for the screens
 * they have open (chat-live-sync-2026-12-15.md). One connection for the page, however many parts listen (the
 * chat's tab and its side panel): a browser talks to one site over few connections, and each long stream
 * holds one. It opens with the first listener and closes with the last.
 *
 * A dropped connection comes back after a wait that doubles (as `useReconnectingEventSource`'s); what was said
 * while it was down is lost, so the listeners are told to read everything again (`onResync`) when it is back,
 * and when the server says a reader fell behind (`{"type":"resync"}`).
 */

const RETRY_MS = 1500;
const MAX_RETRY_MS = 30_000;

const CHANGES: ReadonlySet<string> = new Set<ChatChangeKind>(['created', 'updated', 'deleted', 'messages', 'turn_started', 'turn_ended']);

/** An item of the stream, as the chat reads it; null for one it does not know. */
export const readUserChange = (data: string): ChatChange | 'resync' | null => {
    let item: unknown;
    try {
        item = JSON.parse(data);
    } catch {
        return null;
    }
    if (!item || typeof item !== 'object') return null;
    const { type, session_id: sessionId, change } = item as { type?: unknown; session_id?: unknown; change?: unknown };
    if (type === 'resync') return 'resync';
    if (type !== 'chat' || typeof sessionId !== 'string' || typeof change !== 'string' || !CHANGES.has(change)) return null;
    return { sessionId, change: change as ChatChangeKind };
};

const listeners = new Set<ChatChangeListener>();
let source: EventSource | null = null;
let timer: number | null = null;
let failures = 0;
let dropped = false;

const tellAll = (tell: (listener: ChatChangeListener) => void) => {
    for (const listener of Array.from(listeners)) tell(listener);
};

const connect = () => {
    timer = null;
    if (listeners.size === 0) return;
    const opened = new EventSource(apiUrl(routes.userEvents), { withCredentials: true });
    source = opened;
    opened.onopen = () => {
        failures = 0;
        if (!dropped) return;
        dropped = false;
        tellAll((listener) => listener.onResync());
    };
    opened.onmessage = (event: MessageEvent<string>) => {
        const read = readUserChange(event.data);
        if (read === 'resync') tellAll((listener) => listener.onResync());
        else if (read) tellAll((listener) => listener.onChange(read));
    };
    opened.onerror = () => {
        opened.close();
        if (source !== opened) return;
        source = null;
        if (listeners.size === 0) return;
        failures += 1;
        dropped = true;
        timer = window.setTimeout(connect, reconnectDelayMs(failures, RETRY_MS, MAX_RETRY_MS));
    };
};

const disconnect = () => {
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
    source?.close();
    source = null;
    failures = 0;
    dropped = false;
};

/** Listen to the user's changes; the answer stops (the last one to stop closes the connection). */
export const watchUserChanges = (listener: ChatChangeListener): (() => void) => {
    listeners.add(listener);
    if (!source && timer === null) connect();
    return () => {
        listeners.delete(listener);
        if (listeners.size === 0) disconnect();
    };
};
