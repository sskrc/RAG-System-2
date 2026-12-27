import { useEffect, useEffectEvent } from 'react';
import { releaseWhileHidden, releaseWhilePutAway } from '../lib/releaseWhileHidden';

interface ReconnectingEventSourceOptions {
    /**
     * Built again for every connection, so a reconnect can carry a cursor
     * (the audit log's `since_id`). `null` means "do not connect now".
     */
    url: () => string | null;
    onMessage: (event: MessageEvent) => void;
    /** A connection opened (the first one, or one after a drop). */
    onOpen?: () => void;
    /** A connection dropped; another one follows after the back-off. */
    onDisconnect?: () => void;
    /** Off: no connection, and an open one is closed. */
    enabled?: boolean;
    /**
     * What the stream is about. A new value closes the connection and opens
     * one for the new subject (the photos view scopes its events to the open
     * person); a reconnect alone keeps it.
     */
    connectionKey?: string;
    /** First retry delay; it doubles per failure in a row, up to `maxRetryMs`. */
    retryMs?: number;
    maxRetryMs?: number;
    /**
     * Close while the page stays hidden, and open again when it is shown
     * (`releaseWhileHidden`): a stream of news the page reads again after a
     * drop anyway. `onDisconnect` runs for the close, `onOpen` for the
     * reopening, as for a drop. Off for a stream whose end matters while
     * hidden (a job's progress that starts its download); that one closes only
     * while the browser keeps the page put away (`releaseWhilePutAway`).
     */
    releaseWhenHidden?: boolean;
}

/** Delay before reconnect attempt `failures` (1-based). */
export const reconnectDelayMs = (failures: number, retryMs: number, maxRetryMs: number) =>
    Math.min(retryMs * 2 ** Math.max(0, failures - 1), maxRetryMs);

/**
 * An EventSource that comes back after it drops.
 *
 * The browser's own retry stops for good on an HTTP error, and code that
 * closes the source in `onerror` (to reconnect with a fresh cursor) has to
 * schedule the retry itself. The audit log viewer did; the dashboard's task
 * stream closed on its first error and never reopened, so the queue view went
 * stale until a reload (PA-290). The photos view's stream and the
 * explorer's file-system events did the same until 2026-10-15, and the
 * details panel's summary progress had no `onerror` at all until 2026-10-18
 * (event-stream-followups-2026-10-18.md). Every subscription uses this now; a
 * directory listing's stream is read once and falls back to JSON instead.
 */
export function useReconnectingEventSource(options: ReconnectingEventSourceOptions) {
    const { enabled = true, connectionKey, retryMs = 1500, maxRetryMs = 30_000, releaseWhenHidden = false } = options;

    const buildUrl = useEffectEvent(() => options.url());
    const handleMessage = useEffectEvent((event: MessageEvent) => options.onMessage(event));
    const handleOpen = useEffectEvent(() => options.onOpen?.());
    const handleDisconnect = useEffectEvent(() => options.onDisconnect?.());

    useEffect(() => {
        if (!enabled) return undefined;
        let source: EventSource | null = null;
        let timer: number | null = null;
        let failures = 0;
        let stopped = false;
        let released = false;

        const connect = () => {
            timer = null;
            if (stopped || released) return;
            const url = buildUrl();
            if (!url) return;
            source = new EventSource(url, { withCredentials: true });
            source.onopen = () => {
                failures = 0;
                handleOpen();
            };
            source.onmessage = (event) => handleMessage(event);
            source.onerror = () => {
                source?.close();
                source = null;
                if (stopped) return;
                failures += 1;
                handleDisconnect();
                timer = window.setTimeout(connect, reconnectDelayMs(failures, retryMs, maxRetryMs));
            };
        };

        const release = () => {
            released = true;
            if (timer !== null) window.clearTimeout(timer);
            timer = null;
            if (!source) return;
            source.close();
            source = null;
            handleDisconnect();
        };
        const resume = () => {
            released = false;
            failures = 0;
            connect();
        };
        const stopReleasing = (releaseWhenHidden ? releaseWhileHidden : releaseWhilePutAway)(release, resume);

        connect();

        return () => {
            stopped = true;
            stopReleasing();
            if (timer !== null) window.clearTimeout(timer);
            source?.close();
        };
    }, [connectionKey, enabled, retryMs, maxRetryMs, releaseWhenHidden]);
}
