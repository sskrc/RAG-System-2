// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Inode } from '../../../../types';
import Breadcrumbs from '../../Components/Breadcrumbs';
import FileGrid from '../../Components/FileGrid';
import FileList from '../../Components/FileList';
import { resetRowDragForTest } from '../internalRowDrag';

// explorer-upload-drop-target-2026-12-16.md: files dragged in from the OS go
// into a folder only from its icon and name in the list (all of a tile in the
// grid). The rest of a folder row is the open folder's: the drop is left to
// bubble on to the page's upload zone. Hovering does not open a folder for
// them, and the folder they would go into is reported for the overlay. A crumb
// of the path takes them into its folder, like a folder's name, and unlike a
// folder row it opens when they are held on it.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
    };
});

const inode = (id: number, name: string, kind: string): Inode =>
    ({ id, parent_id: 1, name, kind, size: 1, mtime: '2026-01-01T00:00:00Z', file_uuid: `u-${id}`, acl: {}, owner_uid: 1, owner_gid: 1, mode: 0o644 }) as unknown as Inode;

const FILE = inode(11, 'notes.txt', 'File');
const FOLDER = inode(20, 'docs', 'Directory');

const osTransfer = () => ({ types: ['Files'], items: [], getData: () => '' }) as unknown as DataTransfer;

const rowTransfer = () => {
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
    return event;
};

let root: Root | null = null;
let host: HTMLElement | null = null;
const bodyDrops = vi.fn();
afterEach(() => {
    if (root) act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    resetRowDragForTest();
    document.body.removeEventListener('drop', bodyDrops);
    bodyDrops.mockReset();
    vi.useRealTimers();
});

const mount = (node: React.ReactNode) => {
    host = document.createElement('div');
    document.body.appendChild(host);
    // Stands for the page's upload zone: a drop the folder left alone reaches it.
    document.body.addEventListener('drop', bodyDrops);
    root = createRoot(host);
    act(() => root?.render(node));
};

const rowOf = (name: string) =>
    Array.from(host!.querySelectorAll('[draggable="true"]')).find((el) => el.textContent?.includes(name))!;

const nameOf = (name: string) =>
    Array.from(rowOf(name).querySelectorAll('[data-upload-drop-zone] *')).find((el) => el.textContent === name)!;

const renderList = (props: Record<string, unknown>) => (
    <FileList
        files={[FILE, FOLDER]}
        selectedFiles={[]}
        sortConfig={{ key: 'name', direction: 'asc' }}
        onSort={() => {}}
        onFileClick={() => {}}
        onFileDoubleClick={() => {}}
        {...props}
    />
);

const renderGrid = (props: Record<string, unknown>) => (
    <FileGrid
        files={[FILE, FOLDER]}
        selectedFiles={[]}
        loading={false}
        onFileClick={() => {}}
        onFileDoubleClick={() => {}}
        {...props}
    />
);

describe('OS files over a folder row of the list', () => {
    it('upload into the folder when dropped on its name, and the folder is named as the target', () => {
        const onUploadToFolder = vi.fn();
        const onUploadTargetChange = vi.fn();
        mount(renderList({ onUploadToFolder, onUploadTargetChange }));
        const over = fire(nameOf('docs'), 'dragover', osTransfer());
        expect(over.defaultPrevented).toBe(true);
        expect(onUploadTargetChange).toHaveBeenLastCalledWith(expect.objectContaining({ id: 20 }));
        expect(rowOf('docs').classList.contains('drop-target')).toBe(true);

        fire(nameOf('docs'), 'drop', osTransfer());
        expect(onUploadToFolder).toHaveBeenCalledTimes(1);
        expect(onUploadToFolder.mock.calls[0][1]).toMatchObject({ id: 20 });
        expect(bodyDrops).not.toHaveBeenCalled();
        expect(onUploadTargetChange).toHaveBeenLastCalledWith(null);
    });

    it('are left to the open folder when dropped on the rest of the row', () => {
        const onUploadToFolder = vi.fn();
        const onUploadTargetChange = vi.fn();
        mount(renderList({ onUploadToFolder, onUploadTargetChange }));
        const sizeCell = rowOf('docs').querySelector('.file-list-cell-size')!;
        const over = fire(sizeCell, 'dragover', osTransfer());
        expect(over.defaultPrevented).toBe(false);
        expect(onUploadTargetChange).not.toHaveBeenCalled();
        expect(rowOf('docs').classList.contains('drop-target')).toBe(false);

        fire(sizeCell, 'drop', osTransfer());
        expect(onUploadToFolder).not.toHaveBeenCalled();
        expect(bodyDrops).toHaveBeenCalledTimes(1);
    });

    it('take the target back when the pointer moves from the name to the rest of the row', () => {
        const onUploadTargetChange = vi.fn();
        mount(renderList({ onUploadToFolder: vi.fn(), onUploadTargetChange }));
        fire(nameOf('docs'), 'dragover', osTransfer());
        fire(rowOf('docs').querySelector('.file-list-cell-size')!, 'dragover', osTransfer());
        expect(onUploadTargetChange).toHaveBeenLastCalledWith(null);
        expect(rowOf('docs').classList.contains('drop-target')).toBe(false);
    });

    it('keep the folder as the target while the pointer moves from its icon to its name', () => {
        const onUploadTargetChange = vi.fn();
        mount(renderList({ onUploadToFolder: vi.fn(), onUploadTargetChange }));
        const zone = rowOf('docs').querySelector('[data-upload-drop-zone]')!;
        const icon = zone.firstElementChild!;
        fire(icon, 'dragover', osTransfer());
        const leave = new Event('dragleave', { bubbles: true, cancelable: true });
        Object.defineProperties(leave, { dataTransfer: { value: osTransfer() }, relatedTarget: { value: nameOf('docs') } });
        act(() => { icon.dispatchEvent(leave); });
        expect(onUploadTargetChange).toHaveBeenLastCalledWith(expect.objectContaining({ id: 20 }));
        expect(rowOf('docs').classList.contains('drop-target')).toBe(true);

        const out = new Event('dragleave', { bubbles: true, cancelable: true });
        Object.defineProperties(out, { dataTransfer: { value: osTransfer() }, relatedTarget: { value: document.body } });
        act(() => { nameOf('docs').dispatchEvent(out); });
        expect(onUploadTargetChange).toHaveBeenLastCalledWith(null);
    });

    it('do not open the folder however long they hover its name', () => {
        vi.useFakeTimers();
        const onFileDoubleClick = vi.fn();
        mount(renderList({ onUploadToFolder: vi.fn(), onFileDoubleClick }));
        fire(nameOf('docs'), 'dragover', osTransfer());
        act(() => { vi.advanceTimersByTime(2000); });
        expect(onFileDoubleClick).not.toHaveBeenCalled();
    });

    it('are not taken by a folder where nothing can upload into it (a share\'s list)', () => {
        mount(renderList({}));
        const over = fire(nameOf('docs'), 'dragover', osTransfer());
        expect(over.defaultPrevented).toBe(false);
        expect(rowOf('docs').classList.contains('drop-target')).toBe(false);
        fire(nameOf('docs'), 'drop', osTransfer());
        expect(bodyDrops).toHaveBeenCalledTimes(1);
    });
});

describe('a row moved inside the list', () => {
    it('still goes into a folder from anywhere on its row, and hovering still opens it', () => {
        vi.useFakeTimers();
        const onDropToFolder = vi.fn();
        const onFileDoubleClick = vi.fn();
        mount(renderList({ onDropToFolder, onDropToCurrent: vi.fn(), onFileDoubleClick }));
        const dt = rowTransfer();
        fire(rowOf('notes.txt'), 'dragstart', dt);
        const sizeCell = rowOf('docs').querySelector('.file-list-cell-size')!;
        expect(fire(sizeCell, 'dragover', dt).defaultPrevented).toBe(true);
        act(() => { vi.advanceTimersByTime(1000); });
        expect(onFileDoubleClick).toHaveBeenCalledWith(expect.objectContaining({ id: 20 }));
        fire(sizeCell, 'drop', dt);
        expect(onDropToFolder).toHaveBeenCalledWith([11], expect.objectContaining({ id: 20 }));
    });
});

describe('OS files over a folder tile of the grid', () => {
    it('upload into the folder from anywhere on the tile', () => {
        const onUploadToFolder = vi.fn();
        mount(renderGrid({ onUploadToFolder }));
        const size = rowOf('docs').querySelector('.file-grid-size')!;
        expect(fire(size, 'dragover', osTransfer()).defaultPrevented).toBe(true);
        fire(size, 'drop', osTransfer());
        expect(onUploadToFolder).toHaveBeenCalledTimes(1);
        expect(bodyDrops).not.toHaveBeenCalled();
    });
});

describe('OS files over a crumb of the path', () => {
    const PATH = [{ id: 1, name: 'Root' }, { id: 5, name: 'docs' }, { id: 9, name: 'mine' }];
    const crumbOf = (name: string) =>
        Array.from(host!.querySelectorAll('[data-touch-drop-ino]')).find((el) => el.textContent === name)!;

    it('upload into the crumb\'s folder, which is named as the target', () => {
        const onUploadToFolder = vi.fn();
        const onUploadTargetChange = vi.fn();
        mount(<Breadcrumbs pathStack={PATH} onNavigate={() => {}} onUploadToFolder={onUploadToFolder} onUploadTargetChange={onUploadTargetChange} />);
        expect(fire(crumbOf('docs'), 'dragover', osTransfer()).defaultPrevented).toBe(true);
        expect(onUploadTargetChange).toHaveBeenLastCalledWith({ id: 5, name: 'docs' });
        fire(crumbOf('docs'), 'drop', osTransfer());
        expect(onUploadToFolder).toHaveBeenCalledTimes(1);
        expect(onUploadToFolder.mock.calls[0][1]).toEqual({ id: 5, name: 'docs' });
        expect(bodyDrops).not.toHaveBeenCalled();
        expect(onUploadTargetChange).toHaveBeenLastCalledWith(null);
    });

    it('open the crumb\'s folder when held on it, unlike a folder row', () => {
        vi.useFakeTimers();
        const onNavigate = vi.fn();
        mount(<Breadcrumbs pathStack={PATH} onNavigate={onNavigate} onUploadToFolder={vi.fn()} />);
        fire(crumbOf('docs'), 'dragover', osTransfer());
        act(() => { vi.advanceTimersByTime(300); });
        expect(onNavigate).not.toHaveBeenCalled();
        act(() => { vi.advanceTimersByTime(700); });
        expect(onNavigate).toHaveBeenCalledWith(5, 'docs');
    });

    it('are left to the page where nothing can upload into a crumb (a share\'s path)', () => {
        const onNavigate = vi.fn();
        vi.useFakeTimers();
        mount(<Breadcrumbs pathStack={PATH} onNavigate={onNavigate} />);
        expect(fire(crumbOf('docs'), 'dragover', osTransfer()).defaultPrevented).toBe(false);
        act(() => { vi.advanceTimersByTime(2000); });
        expect(onNavigate).not.toHaveBeenCalled();
        fire(crumbOf('docs'), 'drop', osTransfer());
        expect(bodyDrops).toHaveBeenCalledTimes(1);
    });

    it('leave a row moved onto a crumb as it was: it goes there, and hovering opens the folder', () => {
        vi.useFakeTimers();
        const onNavigate = vi.fn();
        const onDropToFolder = vi.fn();
        mount(
            <>
                {renderList({ onDropToFolder, onDropToCurrent: vi.fn() })}
                <Breadcrumbs pathStack={PATH} onNavigate={onNavigate} onDropToFolder={onDropToFolder} onUploadToFolder={vi.fn()} />
            </>,
        );
        const dt = rowTransfer();
        fire(rowOf('notes.txt'), 'dragstart', dt);
        expect(fire(crumbOf('docs'), 'dragover', dt).defaultPrevented).toBe(true);
        act(() => { vi.advanceTimersByTime(1000); });
        expect(onNavigate).toHaveBeenCalledWith(5, 'docs');
        fire(crumbOf('mine'), 'drop', dt);
        expect(onDropToFolder).toHaveBeenCalledWith([11], 9);
    });
});
