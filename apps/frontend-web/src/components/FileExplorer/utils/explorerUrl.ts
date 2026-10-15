/**
 * Where the explorer is, as the URL and the browser history say it: the
 * open folder (`?dir=`), the selected file (`?file=`), whether its preview
 * is open (`?preview=1`), and the history entries the explorer pushes —
 * one per folder it enters, one for an open preview, one for touch
 * selection — so Back closes what was opened last.
 */

import { api, apiClient } from '../../../lib/api';
import type { Inode } from '../../../types';

export const FILE_QUERY_PARAM = 'file';
export const DIR_QUERY_PARAM = 'dir';
export const PREVIEW_QUERY_PARAM = 'preview';
const EXPLORER_UI_HISTORY_KEY = '__ragExplorerUi';
const EXPLORER_FOLDER_HISTORY_KEY = '__ragExplorerFolder';

export type ExplorerUiHistoryKind = 'preview' | 'selection';

export interface ExplorerUiHistoryEntry {
    kind: ExplorerUiHistoryKind;
    id: string;
    routeKey: string;
}

interface ExplorerFolderHistoryEntry {
    ino: number;
}

let explorerUiHistorySequence = 0;

export const getExplorerRouteKey = (url = new URL(window.location.href)) => (
    `${url.pathname}|${url.searchParams.get(DIR_QUERY_PARAM) ?? ''}`
);

export const getExplorerUiHistoryEntry = (): ExplorerUiHistoryEntry | null => {
    const state = window.history.state;
    if (!state || typeof state !== 'object') return null;
    const candidate = (state as Record<string, unknown>)[EXPLORER_UI_HISTORY_KEY];
    if (!candidate || typeof candidate !== 'object') return null;

    const entry = candidate as Partial<ExplorerUiHistoryEntry>;
    if (
        (entry.kind !== 'preview' && entry.kind !== 'selection')
        || typeof entry.id !== 'string'
        || typeof entry.routeKey !== 'string'
    ) {
        return null;
    }
    return entry as ExplorerUiHistoryEntry;
};

export const pushExplorerUiHistoryEntry = (
    kind: ExplorerUiHistoryKind,
    url = new URL(window.location.href),
): ExplorerUiHistoryEntry => {
    const entry = {
        kind,
        id: `${kind}-${Date.now()}-${++explorerUiHistorySequence}`,
        routeKey: getExplorerRouteKey(url),
    };
    const currentState = window.history.state;
    const nextState = currentState && typeof currentState === 'object'
        ? { ...currentState, [EXPLORER_UI_HISTORY_KEY]: entry }
        : { [EXPLORER_UI_HISTORY_KEY]: entry };
    window.history.pushState(nextState, '', `${url.pathname}${url.search}${url.hash}`);
    return entry;
};

export const removeExplorerUiHistoryMarker = () => {
    const currentState = window.history.state;
    if (!currentState || typeof currentState !== 'object') return;
    const nextState = { ...currentState } as Record<string, unknown>;
    delete nextState[EXPLORER_UI_HISTORY_KEY];
    window.history.replaceState(
        nextState,
        '',
        `${window.location.pathname}${window.location.search}${window.location.hash}`,
    );
};

export const getExplorerFolderHistoryEntry = (): ExplorerFolderHistoryEntry | null => {
    const state = window.history.state;
    if (!state || typeof state !== 'object') return null;
    const candidate = (state as Record<string, unknown>)[EXPLORER_FOLDER_HISTORY_KEY];
    if (!candidate || typeof candidate !== 'object') return null;

    const ino = (candidate as Partial<ExplorerFolderHistoryEntry>).ino;
    return typeof ino === 'number' && Number.isFinite(ino) ? { ino } : null;
};

export const getFolderHistoryState = (ino: number) => {
    const currentState = window.history.state;
    const nextState = currentState && typeof currentState === 'object'
        ? { ...currentState }
        : {};
    delete (nextState as Record<string, unknown>)[EXPLORER_UI_HISTORY_KEY];
    return {
        ...nextState,
        [EXPLORER_FOLDER_HISTORY_KEY]: { ino },
    };
};

export const getDirectoryUrl = (
    dirToken: string | null,
    source = new URL(window.location.href),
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

export const setHistoryUrl = (
    method: 'pushState' | 'replaceState',
    state: unknown,
    url: URL,
) => {
    window.history[method](state, '', `${url.pathname}${url.search}${url.hash}`);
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
        setHistoryUrl(
            index === 0 ? 'replaceState' : 'pushState',
            getFolderHistoryState(folder.id),
            url,
        );
    });
};

const getQueryParamFromUrl = (param: string) => new URLSearchParams(window.location.search).get(param);

const setQueryParamInUrl = (param: string, value: string | null) => {
    const url = new URL(window.location.href);
    if (value) {
        url.searchParams.set(param, value);
    } else {
        url.searchParams.delete(param);
    }

    const next = `${url.pathname}${url.search}${url.hash}`;
    const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (next !== current) {
        window.history.replaceState(window.history.state, '', next);
    }
};

export const getFileUuidFromUrl = () => getQueryParamFromUrl(FILE_QUERY_PARAM);
export const getDirTokenFromUrl = () => getQueryParamFromUrl(DIR_QUERY_PARAM);
export const getPreviewOpenFromUrl = () => {
    const value = getQueryParamFromUrl(PREVIEW_QUERY_PARAM)?.toLowerCase();
    return value === '1' || value === 'true' || value === 'full';
};

export const setFileUuidInUrl = (fileUuid: string | null) => {
    setQueryParamInUrl(FILE_QUERY_PARAM, fileUuid);
};

export const setDirTokenInUrl = (dirToken: string | null) => {
    setQueryParamInUrl(DIR_QUERY_PARAM, dirToken);
};

export const setPreviewOpenInUrl = (isOpen: boolean) => {
    setQueryParamInUrl(PREVIEW_QUERY_PARAM, isOpen ? '1' : null);
};

const isNumericToken = (value: string) => /^\d+$/.test(value);

export const resolveInodeFromToken = async (token: string): Promise<Inode> => {
    try {
        const resp = await apiClient.get(api.fs(`metadata/uuid/${encodeURIComponent(token)}`));
        return resp.data as Inode;
    } catch (uuidErr) {
        if (!isNumericToken(token)) {
            throw uuidErr;
        }

        const resp = await apiClient.get(api.fs(`metadata/${token}`));
        return resp.data as Inode;
    }
};

export const getDirectoryTokenForUrl = (inode: Pick<Inode, 'file_uuid'>) => inode.file_uuid?.trim() || null;
