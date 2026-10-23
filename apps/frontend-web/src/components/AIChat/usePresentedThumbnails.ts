import { useMemo } from 'react';
import { apiUrl, routes } from '../../lib/api';
import { useReconnectingEventSource } from '../../hooks/useReconnectingEventSource';
import { bumpThumbnailNonce } from '../../hooks/useThumbnailNonce';
import type { FsEvent } from '../../hooks/useFsWatcher';
import { hasServerThumbnail } from '../../utils/fileUtils';
import type { Message } from './chatTypes';

/**
 * The inodes of the thread's file cards whose thumbnail the server makes.
 * A folder, a card without an inode (stored before the cards carried one)
 * and a type with no thumbnail are left out: nothing would ever arrive.
 */
export const presentedThumbnailInos = (messages: readonly Message[]): ReadonlySet<number> => {
    const inos = new Set<number>();
    for (const message of messages) {
        for (const file of message.presentedFiles ?? []) {
            if (typeof file.ino !== 'number' || file.ino <= 0 || file.is_dir) continue;
            if (!hasServerThumbnail(file.filename || file.path)) continue;
            inos.add(file.ino);
        }
    }
    return inos;
};

/** The watched inode a server event says has a new thumbnail, if it is one. */
export const thumbnailArrivedFor = (event: FsEvent, watched: ReadonlySet<number>): number | null =>
    event.type === 'attributes_changed' && typeof event.ino === 'number' && watched.has(event.ino) ? event.ino : null;

/**
 * Lets the file cards of the thread show a thumbnail that arrives after them.
 *
 * A file the model wrote (or downloaded) in this turn is presented before
 * the thumbnail worker has run, so its card gets a 404 and shows the icon.
 * The worker says `attributes_changed` once the thumbnail exists, the same
 * event the explorer follows (useLiveInodeSync); here it bumps the nonce
 * that makes the card ask again (present-files-thumbnail-2026-10-23.md).
 * The stream is open only while the thread has such a card.
 */
export const usePresentedThumbnails = (messages: readonly Message[]) => {
    const watched = useMemo(() => presentedThumbnailInos(messages), [messages]);
    useReconnectingEventSource({
        url: () => apiUrl(routes.fsEvents),
        enabled: watched.size > 0,
        onMessage: (message) => {
            let event: FsEvent;
            try {
                event = JSON.parse(message.data) as FsEvent;
            } catch {
                return;
            }
            const ino = thumbnailArrivedFor(event, watched);
            if (ino !== null) bumpThumbnailNonce(ino);
        },
    });
};
