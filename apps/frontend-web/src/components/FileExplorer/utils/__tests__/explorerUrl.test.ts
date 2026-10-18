// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import {
    getDirectoryUrl,
    getExplorerFolderHistoryEntry,
    getExplorerRouteKey,
    getExplorerUiHistoryEntry,
    folderEntryPatch,
    getPreviewOpenFromUrl,
    pushExplorerUiHistoryEntry,
    removeExplorerUiHistoryMarker,
    seedInitialFolderHistory,
    setFileUuidInUrl,
} from '../explorerUrl';
import { pushEntry } from '../../../../router';

const go = (path: string, state: unknown = null) => window.history.replaceState(state, '', path);

beforeEach(() => go('/'));

describe('explorer URL', () => {
    it('reads the preview flag in its three spellings', () => {
        for (const value of ['1', 'true', 'FULL']) {
            go(`/?preview=${value}`);
            expect(getPreviewOpenFromUrl()).toBe(true);
        }
        go('/?preview=0');
        expect(getPreviewOpenFromUrl()).toBe(false);
    });

    it('leaves a folder URL without the file and the preview, keeping the rest', () => {
        const url = getDirectoryUrl('dir-1', new URL('http://x/?file=f&preview=1&tab=explorer#h'));
        expect(url.search).toBe('?tab=explorer&dir=dir-1');
        expect(url.hash).toBe('#h');
        expect(getDirectoryUrl(null, url).searchParams.has('dir')).toBe(false);
    });

    it('writes the file into the URL in place, keeping the history state', () => {
        go('/?dir=d', { mine: 1 });
        const length = window.history.length;
        setFileUuidInUrl('f-1');
        expect(window.location.search).toBe('?dir=d&file=f-1');
        expect(window.history.state).toEqual({ mine: 1 });
        expect(window.history.length).toBe(length);
        setFileUuidInUrl(null);
        expect(window.location.search).toBe('?dir=d');
    });
});

describe('explorer history entries', () => {
    it('pushes a preview entry that names the folder it belongs to, and takes the mark off again', () => {
        go('/?dir=d', { other: true });
        const entry = pushExplorerUiHistoryEntry('preview', new URL('http://localhost/?dir=d&preview=1'));
        expect(entry.kind).toBe('preview');
        expect(entry.routeKey).toBe(getExplorerRouteKey());
        expect(getExplorerUiHistoryEntry()).toEqual(entry);
        expect(window.history.state.other).toBe(true);
        removeExplorerUiHistoryMarker();
        expect(getExplorerUiHistoryEntry()).toBeNull();
        expect(window.history.state.other).toBe(true);
    });

    it('ignores a malformed entry', () => {
        go('/', { __ragExplorerUi: { kind: 'other', id: 'x', routeKey: '/' } });
        expect(getExplorerUiHistoryEntry()).toBeNull();
    });

    it('stamps a folder entry and drops a preview mark from it', () => {
        go('/', { __ragExplorerUi: { kind: 'preview', id: 'p', routeKey: '/|' }, keep: 1 });
        pushEntry('/?dir=7', folderEntryPatch(7));
        const state = window.history.state as Record<string, unknown>;
        expect(state.__ragExplorerFolder).toEqual({ ino: 7 });
        expect(state.__ragExplorerUi).toBeUndefined();
        expect(state.keep).toBe(1);
    });

    it('seeds one history entry per folder of a deep link, so Back walks up', () => {
        const before = window.history.length;
        seedInitialFolderHistory(
            [{ id: 1, name: 'root' }, { id: 5, name: 'a' }, { id: 9, name: 'b' }],
            new URL('http://localhost/?dir=uuid-9&file=f'),
        );
        expect(window.history.length).toBe(before + 2);
        expect(getExplorerFolderHistoryEntry()).toEqual({ ino: 9 });
        expect(window.location.search).toBe('?dir=uuid-9&file=f');
        // Seeding the same folder again adds nothing.
        seedInitialFolderHistory([{ id: 1, name: 'root' }, { id: 9, name: 'b' }], new URL('http://localhost/?dir=uuid-9'));
        expect(window.history.length).toBe(before + 2);
    });
});
