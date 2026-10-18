/**
 * Where the explorer is, as the URL and the browser history say it: the
 * open folder (`?dir=`), the selected file (`?file=`), whether its preview
 * is open (`?preview=1`), and the history entries the explorer pushes —
 * one per folder it enters, one for an open preview, one for touch
 * selection — so Back closes what was opened last.
 */

import { apiClient, apiUrl, routes } from '../../../lib/api';
import {
    currentQuery,
    currentUrl,
    historyMark,
    markId,
    markRecord,
    pushEntry,
    replaceEntry,
    setQuery,
    tabPath,
} from '../../../router';
import type { Inode } from '../../../types';

export const FILE_QUERY_PARAM = 'file';
export const DIR_QUERY_PARAM = 'dir';
export const PREVIEW_QUERY_PARAM = 'preview';

export type ExplorerUiHistoryKind = 'preview' | 'selection';

export interface ExplorerUiHistoryEntry {
    kind: ExplorerUiHistoryKind;
    id: string;
    routeKey: string;
}

interface ExplorerFolderHistoryEntry {
    ino: number;
}

/** The preview or touch selection mode the entry has open. */
const uiMark = historyMark<ExplorerUiHistoryEntry>('__ragExplorerUi', (raw) => {
    const entry = markRecord(raw);
    if (
        (entry?.kind !== 'preview' && entry?.kind !== 'selection')
        || typeof entry.id !== 'string'
        || typeof entry.routeKey !== 'string'
    ) {
        return null;
    }
    return entry as unknown as ExplorerUiHistoryEntry;
});

/** The folder the entry entered. */
const folderMark = historyMark<ExplorerFolderHistoryEntry>('__ragExplorerFolder', (raw) => {
    const ino = markRecord(raw)?.ino;
    return typeof ino === 'number' && Number.isFinite(ino) ? { ino } : null;
});

export const getExplorerRouteKey = (url = currentUrl()) => (
    `${url.pathname}|${url.searchParams.get(DIR_QUERY_PARAM) ?? ''}`
);

export const getExplorerUiHistoryEntry = (): ExplorerUiHistoryEntry | null => uiMark.read();

export const pushExplorerUiHistoryEntry = (
    kind: ExplorerUiHistoryKind,
    url = currentUrl(),
): ExplorerUiHistoryEntry => {
    const entry = { kind, id: markId(kind), routeKey: getExplorerRouteKey(url) };
    pushEntry(url, uiMark.set(entry));
    return entry;
};

export const removeExplorerUiHistoryMarker = () => uiMark.clear();

export const getExplorerFolderHistoryEntry = (): ExplorerFolderHistoryEntry | null => folderMark.read();

/** The marks of an entry that entered folder `ino`: nothing open over it. */
export const folderEntryPatch = (ino: number) => ({ ...uiMark.remove(), ...folderMark.set({ ino }) });

export const getDirectoryUrl = (
    dirToken: string | null,
    source = currentUrl(),
) => {
    const url = new URL(source);
    url.searchParams.delete(FILE_QUERY_PARAM);
    url.searchParams.delete(PREVIEW_QUERY_PARAM);
    if (dirToken) {
        url.searchParams.set(DIR_QUERY_PARAM, dirToken);
    } else {
        url.searchParams.delete(DIR_QUERY_PARAM);
    }
    return url;
};

/**
 * A link into the explorer from another page: the folder (`dir`) or the file
 * (`file`, selected with its details) by its uuid. The explorer reads it when
 * it opens.
 */
export const explorerLink = (target: { dir: string } | { file: string }) => {
    const params = new URLSearchParams('dir' in target ? { [DIR_QUERY_PARAM]: target.dir } : { [FILE_QUERY_PARAM]: target.file });
    return `${tabPath('explorer')}?${params}`;
};

export const seedInitialFolderHistory = (
    path: { id: number; name: string }[],
    finalUrl: URL,
) => {
    const finalFolder = path[path.length - 1];
    if (!finalFolder || finalFolder.id <= 1 || getExplorerFolderHistoryEntry()?.ino === finalFolder.id) {
        return;
    }

    path.forEach((folder, index) => {
        const isFinal = index === path.length - 1;
        const url = isFinal
            ? new URL(finalUrl)
            : getDirectoryUrl(folder.id <= 1 ? null : String(folder.id), finalUrl);
        if (index === 0) replaceEntry(url, folderEntryPatch(folder.id));
        else pushEntry(url, folderEntryPatch(folder.id));
    });
};

const getQueryParamFromUrl = (param: string) => currentQuery().get(param);

export const getFileUuidFromUrl = () => getQueryParamFromUrl(FILE_QUERY_PARAM);
export const getDirTokenFromUrl = () => getQueryParamFromUrl(DIR_QUERY_PARAM);
export const getPreviewOpenFromUrl = () => {
    const value = getQueryParamFromUrl(PREVIEW_QUERY_PARAM)?.toLowerCase();
    return value === '1' || value === 'true' || value === 'full';
};

export const setFileUuidInUrl = (fileUuid: string | null) => {
    setQuery({ [FILE_QUERY_PARAM]: fileUuid });
};

export const setDirTokenInUrl = (dirToken: string | null) => {
    setQuery({ [DIR_QUERY_PARAM]: dirToken });
};

export const setPreviewOpenInUrl = (isOpen: boolean) => {
    setQuery({ [PREVIEW_QUERY_PARAM]: isOpen ? '1' : null });
};

const isNumericToken = (value: string) => /^\d+$/.test(value);

export const resolveInodeFromToken = async (token: string): Promise<Inode> => {
    try {
        const resp = await apiClient.get(apiUrl(routes.metadataByUuid, { uuid: token }));
        return resp.data as Inode;
    } catch (uuidErr) {
        if (!isNumericToken(token)) {
            throw uuidErr;
        }

        const resp = await apiClient.get(apiUrl(routes.metadata, { ino: token }));
        return resp.data as Inode;
    }
};

export const getDirectoryTokenForUrl = (inode: Pick<Inode, 'file_uuid'>) => inode.file_uuid?.trim() || null;
