import { useCallback, useSyncExternalStore } from 'react';

/**
 * Per-inode nonce that makes a thumbnail <img> ask the server again.
 *
 * Thumbnails are produced by the upload pipeline, never by the request that
 * happens to ask first (docs/problem/media-job-queue-2026-09-16.md), so a
 * listing legitimately shows a file for a few seconds before its thumbnail
 * exists: the endpoint answers 404 and the tile falls back to a file icon. The
 * worker emits `attributes_changed` once it has written one, and bumping the
 * nonce from that event is what changes the <img> src. Without it the icon
 * would stay until the listing changed for some unrelated reason, because the
 * inode itself is byte-for-byte the same as before.
 */
const nonces = new Map<number, number>();
const listeners = new Set<() => void>();

export const bumpThumbnailNonce = (ino: number) => {
    nonces.set(ino, (nonces.get(ino) ?? 0) + 1);
    listeners.forEach((listener) => listener());
};

const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
};

export const useThumbnailNonce = (ino: number | undefined): number => {
    const getSnapshot = useCallback(
        () => (typeof ino === 'number' ? nonces.get(ino) ?? 0 : 0),
        [ino],
    );
    // Server-rendered snapshot: no events have arrived yet, so always 0.
    return useSyncExternalStore(subscribe, getSnapshot, () => 0);
};
