/**
 * Reading what the OS dropped onto the explorer: plain files, and folders
 * walked through the (non-standard but universal) FileSystemEntry API.
 *
 * Split in two because of how DataTransfer works: its items are only readable
 * during the drop event itself, so `readDroppedEntries` must run before the
 * first `await`; the walk over the entries can then take its time.
 */

import { isRowDragOnRecord } from './internalRowDrag';

/**
 * An app-internal drag: rows of this document dragged to move. The payload type
 * alone proves nothing (SE-49), so the drag must also be on record
 * (internalRowDrag.ts).
 */
export const isInternalDrag = (dataTransfer: DataTransfer) => isRowDragOnRecord(dataTransfer);

/** Files or folders dragged in from the OS. */
export const isOsFileDrag = (dataTransfer: DataTransfer) =>
    Array.from(dataTransfer.types).includes('Files');

/** Call synchronously inside the drop handler. */
export const readDroppedEntries = (dataTransfer: DataTransfer): FileSystemEntry[] => {
    const entries: FileSystemEntry[] = [];
    const items = dataTransfer.items;
    if (!items) return entries;
    for (let i = 0; i < items.length; i++) {
        const entry = items[i].webkitGetAsEntry();
        if (entry) entries.push(entry);
    }
    return entries;
};

export interface DroppedFiles {
    files: { file: File; path: string }[];
    /**
     * Directories with no entries at all: nothing uploads on their behalf, so
     * the caller creates them explicitly.
     */
    emptyDirs: string[];
}

const readAllEntries = (directory: FileSystemDirectoryEntry) =>
    new Promise<FileSystemEntry[]>((resolve, reject) => {
        const reader = directory.createReader();
        const all: FileSystemEntry[] = [];
        // readEntries hands back one batch at a time; an empty batch is the end.
        const read = () => {
            reader.readEntries((batch) => {
                if (batch.length) {
                    all.push(...batch);
                    read();
                } else {
                    resolve(all);
                }
            }, reject);
        };
        read();
    });

export const collectDroppedFiles = async (entries: FileSystemEntry[]): Promise<DroppedFiles> => {
    const result: DroppedFiles = { files: [], emptyDirs: [] };

    const scan = async (entry: FileSystemEntry, path: string) => {
        if (entry.isFile) {
            const file = await new Promise<File>((resolve, reject) =>
                (entry as FileSystemFileEntry).file(resolve, reject));
            result.files.push({ file, path: path + file.name });
        } else if (entry.isDirectory) {
            const children = await readAllEntries(entry as FileSystemDirectoryEntry);
            if (children.length === 0) {
                result.emptyDirs.push(path + entry.name);
                return;
            }
            for (const child of children) {
                await scan(child, `${path}${entry.name}/`);
            }
        }
    };

    for (const entry of entries) {
        await scan(entry, '');
    }
    return result;
};
