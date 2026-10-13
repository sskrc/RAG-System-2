import { describe, expect, it } from 'vitest';
import { collectDroppedFiles, isInternalDrag, isOsFileDrag } from '../droppedFiles';

const fileEntry = (name: string) => ({
    isFile: true,
    isDirectory: false,
    name,
    file: (resolve: (file: File) => void) => resolve(new File(['x'], name)),
}) as unknown as FileSystemEntry;

const dirEntry = (name: string, children: FileSystemEntry[]) => ({
    isFile: false,
    isDirectory: true,
    name,
    // readEntries hands back batches until an empty one, like the real reader.
    createReader: () => {
        let done = false;
        return {
            readEntries: (resolve: (batch: FileSystemEntry[]) => void) => {
                const batch = done ? [] : children;
                done = true;
                resolve(batch);
            },
        };
    },
}) as unknown as FileSystemEntry;

describe('collectDroppedFiles', () => {
    it('walks folders into relative paths and keeps empty folders apart', async () => {
        const dropped = await collectDroppedFiles([
            fileEntry('a.txt'),
            dirEntry('photos', [fileEntry('b.jpg'), dirEntry('empty', []), dirEntry('2024', [fileEntry('c.jpg')])]),
        ]);
        expect(dropped.files.map((f) => f.path)).toEqual(['a.txt', 'photos/b.jpg', 'photos/2024/c.jpg']);
        expect(dropped.emptyDirs).toEqual(['photos/empty']);
    });
});

describe('drag kinds', () => {
    it('tells files coming from the OS (PA-105)', () => {
        const types = (list: string[]) => ({ types: list }) as unknown as DataTransfer;
        // The payload type alone is not a row drag (SE-49); foreignRowDrag.test.tsx covers the record.
        expect(isInternalDrag(types(['application/json']))).toBe(false);
        expect(isOsFileDrag(types(['application/json']))).toBe(false);
        expect(isOsFileDrag(types(['Files']))).toBe(true);
        expect(isInternalDrag(types(['Files']))).toBe(false);
    });
});
