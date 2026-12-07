import { useMemo } from 'react';
import { apiClient, apiFetchOptional } from '../../../../lib/api';
import { readRange } from '../../../../lib/rangeBuffer';
import { buildChildrenUrl } from './fileUrls';
import { useFileUrls } from './ShareContext';

/**
 * Reading a folder that opens as one file (`x.zarr`, `x.ufo`, `x.mff`...), or a
 * file next to its companions (`case.foam` beside `system/`, a Bruker `1r`
 * beside `procs`), through the routes any file of the explorer has: the
 * `relative` route for each file and the folder's children listing. Each of
 * them is asked of the server as the reader, so a share shows no more of the
 * folder than it shares and nothing here widens that
 * (viewer-external-asset-api-2026-09-21.md).
 */

/** A file the folder viewers read whole: the largest a metadata or table file may be. */
const FOLDER_READ_BYTES_MAX = 64 * 1024 * 1024;

/** How a folder is listed: the owner's by inode number, a share's by the folder's uuid. */
interface FolderLocation {
    ino?: number;
    uuid?: string;
}

/** One row of a folder's listing. */
export interface FolderEntry extends FolderLocation {
    name: string;
    isDir: boolean;
    size: number;
    /** When the entry was last written, as the server states it. */
    mtime?: string;
}

/** A file past the size a viewer was willing to read whole (`ReadOptions.maxBytes`). */
export class FolderFileTooLarge extends Error {
    constructor() {
        super('too-large');
    }
}

interface ReadOptions {
    signal?: AbortSignal;
    /** Refuse a file larger than this (default 64 MiB). Not used with `range`. */
    maxBytes?: number;
    /** Only these bytes (inclusive end): a header, a block. */
    range?: { start: number; end: number };
}

export interface FolderReader {
    /** The bytes at `path` under the folder, or null when there is no such file (or it is not readable); throws `FolderFileTooLarge` past `maxBytes`. */
    readBytes: (path: string, options?: ReadOptions) => Promise<Uint8Array | null>;
    readText: (path: string, options?: ReadOptions) => Promise<string | null>;
    /** Parsed JSON, or null when missing or not JSON. */
    readJson: (path: string, options?: ReadOptions) => Promise<unknown>;
    /** The entries of the folder at `path` ('' is the folder itself); empty when it cannot be listed. */
    list: (path?: string, signal?: AbortSignal) => Promise<FolderEntry[]>;
}

interface FolderReaderTarget {
    /** The folder (or, with `isFolder` false, the file whose directory is read). */
    fileUuid: string;
    shareToken?: string;
    /** The uuid of the folder that holds the file: a share's listing is named by it. */
    shareParentUuid?: string;
    /** The folder's inode number (`isFolder`), or the file's parent's (a file). */
    listIno?: number;
    /** The preview shows a folder as a file; false when it shows a file in a folder. */
    isFolder: boolean;
}

const parseListing = (data: unknown): FolderEntry[] => {
    if (!Array.isArray(data)) return [];
    return data.flatMap((item: Record<string, unknown>) => {
        const name = typeof item.name === 'string' ? item.name : '';
        if (!name) return [];
        return [{
            name,
            isDir: item.kind === 'Directory' || item.is_dir === true,
            size: typeof item.size === 'number' ? item.size : 0,
            mtime: typeof item.mtime === 'string' ? item.mtime : undefined,
            ino: typeof item.id === 'number' ? item.id : undefined,
            uuid: typeof item.file_uuid === 'string' ? item.file_uuid.trim() : undefined,
        }];
    });
};

const splitPath = (path: string) => path.split('/').filter((part) => part && part !== '.');

/** The reader of one folder: stable while the folder is, so an effect may be keyed on it. */
export const useFolderReader = ({ fileUuid, shareToken, shareParentUuid, listIno, isFolder }: FolderReaderTarget): FolderReader => {
    const { relativeAssetUrl } = useFileUrls({ shareToken });
    return useMemo(() => {
        const root: FolderLocation = isFolder ? { ino: listIno, uuid: fileUuid } : { ino: listIno, uuid: shareParentUuid };
        const listings = new Map<string, Promise<FolderEntry[]>>();
        const locations = new Map<string, FolderLocation>([['', root]]);

        const listAt = (location: FolderLocation, signal?: AbortSignal): Promise<FolderEntry[]> => {
            const url = buildChildrenUrl(location.ino, shareToken, location.uuid);
            if (!url) return Promise.resolve([]);
            return apiClient.get<unknown>(url, { signal }).then((res) => parseListing(res.data), () => []);
        };
        const list = async (path = '', signal?: AbortSignal): Promise<FolderEntry[]> => {
            const steps = splitPath(path);
            let walked = '';
            for (const step of steps) {
                const parent = walked;
                walked = walked ? `${walked}/${step}` : step;
                if (locations.has(walked)) continue;
                const entries = await list(parent, signal);
                const child = entries.find((entry) => entry.isDir && entry.name === step);
                if (!child) return [];
                locations.set(walked, { ino: child.ino, uuid: child.uuid });
            }
            const key = steps.join('/');
            const location = locations.get(key);
            if (!location) return [];
            let cached = listings.get(key);
            if (!cached) {
                cached = listAt(location, signal);
                listings.set(key, cached);
                // An aborted listing is not kept: the next reader asks again.
                void cached.then((entries) => { if (signal?.aborted && entries.length === 0) listings.delete(key); });
            }
            return cached;
        };

        const readBytes = async (path: string, options: ReadOptions = {}): Promise<Uint8Array | null> => {
            const { signal, maxBytes = FOLDER_READ_BYTES_MAX, range } = options;
            const url = relativeAssetUrl(fileUuid, path);
            if (range) {
                try {
                    // `end` is inclusive here and exclusive for `readRange`; a server that ignored Range answers from byte 0.
                    const read = await readRange(url, range.start, range.end + 1, { signal });
                    return read.bytes.subarray(Math.max(0, range.start - read.offset));
                } catch (error) {
                    if (signal?.aborted) throw error;
                    return null;
                }
            }
            const res = await apiFetchOptional(url, { signal });
            if (!res) return null;
            if (Number(res.headers.get('content-length') ?? 0) > maxBytes) throw new FolderFileTooLarge();
            const bytes = new Uint8Array(await res.arrayBuffer());
            if (bytes.byteLength > maxBytes) throw new FolderFileTooLarge();
            return bytes;
        };
        const readText = async (path: string, options?: ReadOptions) => {
            try {
                const bytes = await readBytes(path, options);
                return bytes ? new TextDecoder('utf-8').decode(bytes) : null;
            } catch (e) {
                if (e instanceof FolderFileTooLarge) return null;
                throw e;
            }
        };
        const readJson = async (path: string, options?: ReadOptions): Promise<unknown> => {
            const text = await readText(path, options);
            if (text === null) return null;
            try {
                return JSON.parse(text);
            } catch {
                return null;
            }
        };
        return { readBytes, readText, readJson, list };
    }, [fileUuid, isFolder, listIno, relativeAssetUrl, shareParentUuid, shareToken]);
};
