import type { FsEvent } from '../../hooks/useFsWatcher';

/**
 * The watched inode a server event says has a new thumbnail, if it is one.
 * `watched` are the chat's ids of the files it shows, which are the inodes'
 * numbers as strings (`AppFile.id`).
 */
export const thumbnailArrivedFor = (event: FsEvent, watched: ReadonlySet<string>): number | null =>
    event.type === 'attributes_changed' && typeof event.ino === 'number' && watched.has(String(event.ino)) ? event.ino : null;
