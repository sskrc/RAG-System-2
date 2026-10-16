// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Inode } from '../../../../types';
import FileGrid from '../../Components/FileGrid';
import FileList from '../../Components/FileList';
import { resetRowDragForTest } from '../internalRowDrag';

// security-review-fixes-2026-10-12.md SE-49: a row of this document moves only
// because its dragstart wrote the record (internalRowDrag.ts). foreignRowDrag
// calls beginRowDrag itself; this goes through the real rows, from dragstart
// to drop, so that a row that stops calling it (and every move with it) is
// caught here and not in a browser.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
    // The list's overlay scrollbar measures with it, and jsdom has none.
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
    };
});

const inode = (id: number, name: string, kind: string): Inode =>
    ({ id, parent_id: 1, name, kind, size: 1, mtime: '2026-01-01T00:00:00Z', file_uuid: `u-${id}`, acl: {}, owner_uid: 1, owner_gid: 1, mode: 0o644 }) as unknown as Inode;

const FILE = inode(11, 'notes.txt', 'File');
const OTHER = inode(12, 'other.txt', 'File');
const FOLDER = inode(20, 'docs', 'Directory');

const storeTransfer = () => {
    const store: Record<string, string> = {};
    return {
        get types() { return Object.keys(store); },
        setData: (type: string, value: string) => { store[type] = value; },
        getData: (type: string) => store[type] ?? '',
        effectAllowed: 'uninitialized',
        items: [],
    } as unknown as DataTransfer;
};

const fire = (target: Element, type: string, dataTransfer: DataTransfer) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
    act(() => { target.dispatchEvent(event); });
};

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
    if (root) act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    resetRowDragForTest();
});

const rowOf = (name: string) =>
    Array.from(host!.querySelectorAll('[draggable="true"]')).find((el) => el.textContent?.includes(name))!;

const mount = (node: React.ReactNode) => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root?.render(node));
};

const views: Array<[string, (props: Record<string, unknown>) => React.ReactNode, string]> = [
    [
        'FileList',
        (props) => (
            <FileList
                files={[FILE, OTHER, FOLDER]}
                selectedFiles={[]}
                sortConfig={{ key: 'name', direction: 'asc' }}
                onSort={() => {}}
                onFileClick={() => {}}
                onFileDoubleClick={() => {}}
                {...props}
            />
        ),
        '.file-list-panel',
    ],
    [
        'FileGrid',
        (props) => (
            <FileGrid
                files={[FILE, OTHER, FOLDER]}
                selectedFiles={[]}
                loading={false}
                onFileClick={() => {}}
                onFileDoubleClick={() => {}}
                {...props}
            />
        ),
        '.file-grid-container',
    ],
];

describe.each(views)('a row of %s, from dragstart to drop', (_name, render, containerSelector) => {
    it('carries the inode on the drag and moves it into a folder row', () => {
        const onDropToFolder = vi.fn();
        mount(render({ onDropToFolder, onDropToCurrent: vi.fn() }));
        const dt = storeTransfer();
        fire(rowOf('notes.txt'), 'dragstart', dt);
        expect(dt.getData('application/json')).toBe('[11]');
        expect(dt.effectAllowed).toBe('move');
        fire(rowOf('docs'), 'dragover', dt);
        fire(rowOf('docs'), 'drop', dt);
        expect(onDropToFolder).toHaveBeenCalledTimes(1);
        expect(onDropToFolder.mock.calls[0][0]).toEqual([11]);
        expect(onDropToFolder.mock.calls[0][1]).toMatchObject({ id: 20 });
    });

    it('moves it into the current folder when it is dropped on the empty space', () => {
        const onDropToCurrent = vi.fn();
        mount(render({ onDropToFolder: vi.fn(), onDropToCurrent }));
        const dt = storeTransfer();
        fire(rowOf('notes.txt'), 'dragstart', dt);
        const container = host!.querySelector(containerSelector)!;
        expect(container).not.toBeNull();
        const over = new Event('dragover', { bubbles: true, cancelable: true });
        Object.defineProperty(over, 'dataTransfer', { value: dt });
        act(() => { container.dispatchEvent(over); });
        expect(over.defaultPrevented).toBe(true);
        fire(container, 'drop', dt);
        expect(onDropToCurrent).toHaveBeenCalledWith([11]);
    });

    it('moves every selected row when the dragged one is selected', () => {
        const onDropToFolder = vi.fn();
        mount(render({ onDropToFolder, onDropToCurrent: vi.fn(), selectedFiles: [FILE, OTHER] }));
        const dt = storeTransfer();
        fire(rowOf('notes.txt'), 'dragstart', dt);
        fire(rowOf('docs'), 'drop', dt);
        expect(onDropToFolder.mock.calls[0][0]).toEqual([11, 12]);
    });

    it('moves nothing when the same payload arrives from a drag that did not start on a row', () => {
        const onDropToFolder = vi.fn();
        const onDropToCurrent = vi.fn();
        mount(render({ onDropToFolder, onDropToCurrent }));
        const foreign = storeTransfer();
        foreign.setData('application/json', '[11]');
        fire(rowOf('docs'), 'drop', foreign);
        fire(host!.querySelector(containerSelector)!, 'drop', foreign);
        expect(onDropToFolder).not.toHaveBeenCalled();
        expect(onDropToCurrent).not.toHaveBeenCalled();
    });

    it('forgets the drag at dragend, so a later drop of the same payload moves nothing', () => {
        const onDropToFolder = vi.fn();
        mount(render({ onDropToFolder, onDropToCurrent: vi.fn() }));
        const dt = storeTransfer();
        fire(rowOf('notes.txt'), 'dragstart', dt);
        fire(rowOf('notes.txt'), 'dragend', dt);
        fire(rowOf('docs'), 'drop', dt);
        expect(onDropToFolder).not.toHaveBeenCalled();
    });
});
