/**
 * Uploading folders through the File System Access API: a folder picked
 * with showDirectoryPicker(), or pasted (getAsFileSystemHandle()). Both
 * hand over real directory handles, which list empty folders too.
 */

export interface FileSystemHandleLike {
    kind: 'file' | 'directory';
    name: string;
    getFile: () => Promise<File>;
    values: () => AsyncIterable<FileSystemHandleLike>;
}

// A directory that holds a file is created as a side effect of uploading that
// file, since the server builds the parent chain out of the file's relative
// path. A directory with nothing under it has no such file, so the empty ones
// are collected separately and created explicitly (mkdir -p, so recording the
// empty leaf is enough to bring its ancestors along).
export const scanDirectoryHandle = async (
    dir: FileSystemHandleLike,
    path: string,
    out: { file: File; path?: string }[],
    emptyDirs: string[]
) => {
    let isEmpty = true;
    for await (const child of dir.values()) {
        isEmpty = false;
        if (child.kind === 'file') {
            const file = await child.getFile().catch(() => null);
            if (file) out.push({ file, path: path + file.name });
        } else {
            await scanDirectoryHandle(child, `${path}${child.name}/`, out, emptyDirs);
        }
    }
    if (isEmpty) emptyDirs.push(path.replace(/\/$/, ''));
};

// Collects uploadable entries from a paste. Directories only come through
// getAsFileSystemHandle() (Chromium, secure context) — getAsFile() yields null
// for them. Handles/files must be grabbed synchronously inside the paste event,
// before any await, because the DataTransferItems are neutered afterwards.
export const collectClipboardUploads = (clipboardData: DataTransfer | null) => {
    if (!clipboardData) return null;

    const fileItems = Array.from(clipboardData.items || []).filter(item => item.kind === 'file');
    if (fileItems.length === 0) return null;

    const captured = fileItems.map(item => ({
        file: item.getAsFile(),
        handlePromise: 'getAsFileSystemHandle' in item
            ? (item as DataTransferItem & { getAsFileSystemHandle: () => Promise<FileSystemHandleLike | null> })
                .getAsFileSystemHandle().catch(() => null)
            : null,
    }));

    return (async () => {
        const uploads: { file: File; path?: string }[] = [];
        const emptyDirs: string[] = [];
        for (const { file, handlePromise } of captured) {
            const handle = handlePromise ? await handlePromise : null;
            if (handle?.kind === 'directory') {
                await scanDirectoryHandle(handle, `${handle.name}/`, uploads, emptyDirs);
            } else if (file) {
                uploads.push({ file });
            } else if (handle?.kind === 'file') {
                const handleFile = await handle.getFile().catch(() => null);
                if (handleFile) uploads.push({ file: handleFile });
            }
        }
        return { uploads, emptyDirs };
    })();
};
