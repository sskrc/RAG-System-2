import type { FsEvent } from '../../hooks/useFsWatcher';

/** The watched inode a server event says has a new thumbnail, if it is one. */
export const thumbnailArrivedFor = (event: FsEvent, watched: ReadonlySet<number>): number | null =>
    event.type === 'attributes_changed' && typeof event.ino === 'number' && watched.has(event.ino) ? event.ino : null;
