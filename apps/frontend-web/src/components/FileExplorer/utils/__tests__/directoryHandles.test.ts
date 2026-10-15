import { describe, expect, it } from 'vitest';
import { collectClipboardUploads, scanDirectoryHandle, type FileSystemHandleLike } from '../directoryHandles';

const file = (name: string): FileSystemHandleLike => ({
    kind: 'file',
    name,
    getFile: async () => new File([name], name),
    values: async function* () { /* a file has no children */ },
});
const dir = (name: string, children: FileSystemHandleLike[]): FileSystemHandleLike => ({
    kind: 'directory',
    name,
    getFile: async () => { throw new Error('a directory'); },
    values: async function* () { yield* children; },
});

describe('scanDirectoryHandle', () => {
    it('lists the files under their paths and records the empty folders', async () => {
        const out: { file: File; path?: string }[] = [];
        const empty: string[] = [];
        const tree = dir('photos', [file('a.jpg'), dir('2026', [file('b.jpg'), dir('empty', [])]), dir('also-empty', [])]);
        await scanDirectoryHandle(tree, 'photos/', out, empty);
        expect(out.map((entry) => entry.path)).toEqual(['photos/a.jpg', 'photos/2026/b.jpg']);
        expect(empty).toEqual(['photos/2026/empty', 'photos/also-empty']);
    });

    it('records a picked folder that is itself empty', async () => {
        const empty: string[] = [];
        await scanDirectoryHandle(dir('nothing', []), 'nothing/', [], empty);
        expect(empty).toEqual(['nothing']);
    });
});

describe('collectClipboardUploads', () => {
    const item = (entry: { file?: File | null; handle?: FileSystemHandleLike | null; kind?: string }) => ({
        kind: entry.kind ?? 'file',
        getAsFile: () => entry.file ?? null,
        ...(entry.handle !== undefined ? { getAsFileSystemHandle: async () => entry.handle } : {}),
    });
    const clipboard = (items: ReturnType<typeof item>[]) => ({ items }) as unknown as DataTransfer;

    it('is null when the paste holds no files', () => {
        expect(collectClipboardUploads(null)).toBeNull();
        expect(collectClipboardUploads(clipboard([item({ kind: 'string' })]))).toBeNull();
    });

    it('takes plain files, files behind handles, and walks pasted folders', async () => {
        const uploads = await collectClipboardUploads(clipboard([
            item({ file: new File(['x'], 'plain.txt') }),
            item({ file: null, handle: file('handle.txt') }),
            item({ file: null, handle: dir('folder', [file('in.txt'), dir('empty', [])]) }),
        ]));
        expect(uploads?.uploads.map((entry) => entry.path ?? entry.file.name)).toEqual(['plain.txt', 'handle.txt', 'folder/in.txt']);
        expect(uploads?.emptyDirs).toEqual(['folder/empty']);
    });
});
