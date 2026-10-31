import { apiUrl, routes } from '../../lib/api';
import { useReconnectingEventSource } from '../../hooks/useReconnectingEventSource';
import { bumpThumbnailNonce } from '../../hooks/useThumbnailNonce';
import type { FsEvent } from '../../hooks/useFsWatcher';
import { thumbnailArrivedFor } from './thumbnailArrival';

/**
 * Lets the file cards of the thread show a thumbnail that arrives after them
 * (`ChatHost.PresentedThumbnailSync`).
 *
 * A file the model wrote (or downloaded) in this turn is presented before
 * the thumbnail worker has run, so its card gets a 404 and shows the icon.
 * The worker says `attributes_changed` once the thumbnail exists, the same
 * event the explorer follows (useLiveInodeSync); here it bumps the nonce
 * that makes the card ask again (present-files-thumbnail-2026-10-23.md).
 * The stream is open only while this is mounted, and the chat mounts it only
 * while the thread has such a card.
 */
const PresentedThumbnailSync = ({ inos }: { inos: ReadonlySet<number> }) => {
    useReconnectingEventSource({
        url: () => apiUrl(routes.fsEvents),
        enabled: inos.size > 0,
        onMessage: (message) => {
            let event: FsEvent;
            try {
                event = JSON.parse(message.data) as FsEvent;
            } catch {
                return;
            }
            const ino = thumbnailArrivedFor(event, inos);
            if (ino !== null) bumpThumbnailNonce(ino);
        },
    });
    return null;
};

export default PresentedThumbnailSync;
