// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    currentUrl,
    historyMark,
    markRecord,
    navigate,
    onHistoryPop,
    pushEntry,
    replaceEntry,
    setQuery,
} from '../history';
import { isTabAvailable, openTab, type TabAccess } from '../tabs';
import { tabFromPath } from '../tabNames';

// architecture-review-router-2026-10-18.md

const folder = historyMark('folder', (raw) => {
    const record = markRecord(raw);
    return typeof record?.ino === 'number' ? { ino: record.ino } : null;
});
const preview = historyMark('preview', (raw) => (typeof raw === 'string' ? raw : null));

/** Back, as the browser does it: the entry moves, then popstate fires. */
const back = () => new Promise<void>((resolve) => {
    const done = () => {
        window.removeEventListener('popstate', done);
        resolve();
    };
    window.addEventListener('popstate', done);
    window.history.back();
});

beforeEach(() => {
    window.history.replaceState(null, '', '/explorer');
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe('history entries and marks', () => {
    it('pushes an entry that keeps the marks it does not change', () => {
        pushEntry('/explorer?dir=a', folder.set({ ino: 5 }));
        pushEntry('/explorer?dir=a&file=b', preview.set('p-1'));
        expect(folder.read()).toEqual({ ino: 5 });
        expect(preview.read()).toBe('p-1');
        pushEntry(null, { ...folder.set({ ino: 7 }), ...preview.remove() });
        expect(folder.read()).toEqual({ ino: 7 });
        expect(preview.read()).toBeNull();
        expect(currentUrl().search).toBe('?dir=a&file=b');
    });

    it('reads a mark from a popstate\'s state, and ignores a shape it does not know', () => {
        expect(folder.read({ folder: { ino: 3 } })).toEqual({ ino: 3 });
        expect(folder.read({ folder: 'nope' })).toBeNull();
        expect(folder.read(null)).toBeNull();
    });

    it('changes the query in place and keeps the marks', () => {
        replaceEntry(null, preview.set('p-2'));
        const length = window.history.length;
        setQuery({ file: 'x', dir: null });
        expect(currentUrl().search).toBe('?file=x');
        expect(preview.read()).toBe('p-2');
        expect(window.history.length).toBe(length);
    });

    it('clears a mark only when the entry has it', () => {
        const replace = vi.spyOn(window.history, 'replaceState');
        preview.clear();
        expect(replace).not.toHaveBeenCalled();
        replaceEntry(null, preview.set('p-3'));
        preview.clear();
        expect(preview.read()).toBeNull();
    });

    it('navigates to another page with no marks, and not to the page it is on', () => {
        replaceEntry(null, preview.set('p-4'));
        const push = vi.spyOn(window.history, 'pushState');
        navigate('/photos?person=5');
        expect(currentUrl().pathname).toBe('/photos');
        expect(preview.read()).toBeNull();
        navigate('/photos?person=5');
        expect(push).toHaveBeenCalledTimes(1);
    });

    it('tells the pop listeners about Back, in the order they came', async () => {
        pushEntry('/explorer?dir=a', folder.set({ ino: 5 }));
        const heard: string[] = [];
        const stopFirst = onHistoryPop(() => heard.push(`first ${currentUrl().search}`));
        const stopSecond = onHistoryPop((event) => heard.push(`second ${folder.read(event.state)?.ino ?? 'none'}`));
        await back();
        expect(heard).toEqual(['first ', 'second none']);
        stopFirst();
        stopSecond();
    });
});

describe('tabs', () => {
    const everyone: TabAccess = { isAdmin: false, photosEnabled: false, aiEnabled: false };

    it('reads the page from the path, and the explorer from anything else', () => {
        expect(tabFromPath('/photos')).toBe('photos');
        expect(tabFromPath('/Chat/x')).toBe('chat');
        expect(tabFromPath('/')).toBe('explorer');
        expect(tabFromPath('/share/abc')).toBe('explorer');
    });

    it('opens a page only for who may', () => {
        expect(isTabAvailable('explorer', everyone)).toBe(true);
        expect(isTabAvailable('settings', everyone)).toBe(true);
        expect(isTabAvailable('photos', everyone)).toBe(false);
        expect(isTabAvailable('photos', { ...everyone, photosEnabled: true })).toBe(true);
        expect(isTabAvailable('dashboard', { ...everyone, isAdmin: true })).toBe(true);
        expect(isTabAvailable('chat', { ...everyone, aiEnabled: true })).toBe(true);
    });

    it('keeps the query of the page already open', () => {
        window.history.replaceState(null, '', '/photos?person=5');
        openTab('photos');
        expect(currentUrl().search).toBe('?person=5');
        openTab('explorer');
        expect(`${currentUrl().pathname}${currentUrl().search}`).toBe('/explorer');
    });
});
