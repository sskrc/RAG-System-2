import { apiUrl, routes } from './api';
import { reconnectDelayMs } from '../hooks/useReconnectingEventSource';
import { releaseWhileHidden } from './releaseWhileHidden';

/**
 * `GET /api/fs/user/events` (the server's `user_events.rs`): what changed of the user's own, for the screens
 * they have open (chat-live-sync-2026-12-15.md, live-sync-photos-2026-12-15.md). One connection for the page,
 * however many parts listen (the chat's tab and its side panel, the photos): a browser talks to one site over
 * few connections, and each long stream holds one. It opens with the first listener and closes with the last.
 *
 * A dropped connection comes back after a wait that doubles (as `useReconnectingEventSource`'s); what was said
 * while it was down is lost, so the listeners are told to read everything again (`onResync`) when it is back,
 * and when the server says a reader fell behind (`{"type":"resync"}`).
 *
 * Every page listens (the transfers panel follows the jobs begun on other screens), so a page that stays
 * hidden lets the connection go and opens it again when shown, as after a drop
 * (`releaseWhileHidden`, editor-open-speed-2026-12-15.md S1).
 */

/** One item of the user's news; the server names whose it is and passes on only the caller's. */
export type UserNewsItem =
    | { type: 'chat'; session_id: string; change: string }
    | { type: 'photos'; change: 'albums' | 'settings' }
    /** A job of the user's began (live-sync-tail-2026-12-15.md T2). */
    | { type: 'jobs' }
    /** The deployment's settings or external mounts changed; told to admins only (code-leftovers-2026-12-20.md L2). */
    | { type: 'settings' }
    /** The user's own SMB access changed (code-leftovers-2026-12-20.md L12). */
    | { type: 'smb' }
    /** What the chat keeps for the user beside their conversations changed (code-leftovers-2026-12-20.md L11). */
    | { type: 'chat_settings'; change: 'memory' | 'schedules' | 'instructions' | 'shares' };

export interface UserNewsListener {
    onItem: (item: UserNewsItem) => void;
    /** Some items may have been missed: read again what is shown. */
    onResync: () => void;
}

const RETRY_MS = 1500;
const MAX_RETRY_MS = 30_000;

/** An item of the stream; null for one this page does not know. */
export const readUserNews = (data: string): UserNewsItem | 'resync' | null => {
    let item: unknown;
    try {
        item = JSON.parse(data);
    } catch {
        return null;
    }
    if (!item || typeof item !== 'object') return null;
    const { type, session_id: sessionId, change } = item as { type?: unknown; session_id?: unknown; change?: unknown };
    if (type === 'resync') return 'resync';
    if (type === 'chat' && typeof sessionId === 'string' && typeof change === 'string') return { type, session_id: sessionId, change };
    if (type === 'photos' && (change === 'albums' || change === 'settings')) return { type, change };
    if (type === 'jobs' || type === 'settings' || type === 'smb') return { type };
    if (type === 'chat_settings' && (change === 'memory' || change === 'schedules' || change === 'instructions' || change === 'shares')) return { type, change };
    return null;
};

const listeners = new Set<UserNewsListener>();
let source: EventSource | null = null;
let timer: number | null = null;
let failures = 0;
let dropped = false;
/** The page stayed hidden: no connection until it is shown. */
let released = false;
let stopReleasing: (() => void) | null = null;

const tellAll = (tell: (listener: UserNewsListener) => void) => {
    for (const listener of Array.from(listeners)) tell(listener);
};

const connect = () => {
    timer = null;
    if (listeners.size === 0 || released) return;
    const opened = new EventSource(apiUrl(routes.userEvents), { withCredentials: true });
    source = opened;
    opened.onopen = () => {
        failures = 0;
        if (!dropped) return;
        dropped = false;
        tellAll((listener) => listener.onResync());
    };
    opened.onmessage = (event: MessageEvent<string>) => {
        const read = readUserNews(event.data);
        if (read === 'resync') tellAll((listener) => listener.onResync());
        else if (read) tellAll((listener) => listener.onItem(read));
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

const close = () => {
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
    source?.close();
    source = null;
};

const disconnect = () => {
    close();
    stopReleasing?.();
    stopReleasing = null;
    released = false;
    failures = 0;
    dropped = false;
};

/** Hidden long enough: the connection goes, and what is said meanwhile is read again on return. */
const release = () => {
    released = true;
    close();
    dropped = true;
};

const resume = () => {
    released = false;
    failures = 0;
    connect();
};

/** Listen to the user's news; the answer stops (the last one to stop closes the connection). */
export const watchUserNews = (listener: UserNewsListener): (() => void) => {
    listeners.add(listener);
    if (!stopReleasing) stopReleasing = releaseWhileHidden(release, resume);
    if (!source && timer === null) connect();
    return () => {
        listeners.delete(listener);
        if (listeners.size === 0) disconnect();
    };
};
