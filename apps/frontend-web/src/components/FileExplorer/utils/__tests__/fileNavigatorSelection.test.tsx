// @vitest-environment jsdom
import { act, useState } from 'react';
import type React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Inode } from '../../../../types';
import { useFileNavigatorSelection, type SelectionReason } from '../fileNavigator';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom lays nothing out: the keyboard keeps rows in view by scrolling, which does nothing here.
Element.prototype.scrollIntoView = () => {};

const files = [1, 2, 3, 4, 5].map((id) => ({ id, name: `f${id}`, parent_id: 1, kind: 'File' }) as Inode);
let host: HTMLElement;
let root: Root;
let log: { ids: number[]; reason: SelectionReason }[];
let api: ReturnType<typeof useFileNavigatorSelection>;
const capture = (value: ReturnType<typeof useFileNavigatorSelection>) => { api = value; };
let opened: number[];
let deleted: { ids: number[]; permanent: boolean }[];

const Harness = ({ toggles = false, out }: { toggles?: boolean; out: (value: ReturnType<typeof useFileNavigatorSelection>) => void }) => {
    const [selected, setSelected] = useState<Inode[]>([]);
    const api = useFileNavigatorSelection({
        files,
        selectedFiles: selected,
        onSelect: (next, reason) => {
            log.push({ ids: next.map((file) => file.id), reason });
            setSelected(next);
        },
        viewMode: 'list',
        fileNavigatorRef: { current: host.firstElementChild as HTMLDivElement | null },
        onOpenFile: (file) => opened.push(file.id),
        onDeleteFiles: (targets, permanent) => deleted.push({ ids: targets.map((file) => file.id), permanent }),
        clickToggles: () => toggles,
    });
    out(api);
    return (
        <div tabIndex={0} onKeyDown={api.handleKeyDown} onMouseDownCapture={api.handleMouseDownCapture}>
            {files.map((file) => (
                <div key={file.id} data-file-id={file.id} onClick={(e) => api.handleFileClick(e, file)}>{file.name}</div>
            ))}
            <span className="empty">empty</span>
        </div>
    );
};

const row = (id: number) => host.querySelector(`[data-file-id="${id}"]`) as HTMLElement;
const clickRow = (id: number, init: MouseEventInit = {}) => act(() => {
    row(id).dispatchEvent(new MouseEvent('click', { bubbles: true, ...init }));
});
const press = (key: string, init: KeyboardEventInit = {}) => act(() => {
    (host.firstElementChild as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key, code: key === ' ' ? 'Space' : key, bubbles: true, cancelable: true, ...init }));
});
const last = () => log[log.length - 1];

const mount = (element: React.ReactElement<{ out?: unknown }>) => act(() => root.render(element));

beforeEach(() => {
    log = [];
    opened = [];
    deleted = [];
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});

afterEach(() => {
    act(() => root.unmount());
    host.remove();
});

describe('useFileNavigatorSelection', () => {
    it('selects on click, toggles with Ctrl, takes the range from the anchor with Shift', () => {
        mount(<Harness out={capture} />);
        clickRow(2);
        expect(last()).toEqual({ ids: [2], reason: 'click' });
        clickRow(4, { ctrlKey: true });
        expect(last()).toEqual({ ids: [2, 4], reason: 'toggle' });
        clickRow(5, { shiftKey: true });
        expect(last()).toEqual({ ids: [2, 3, 4, 5], reason: 'range' });
        expect(api.cursorId).toBe(5);
    });

    it('reports an emptied toggle as a clear, and forgets the cursor', () => {
        mount(<Harness out={capture} />);
        clickRow(3);
        clickRow(3, { ctrlKey: true });
        expect(last()).toEqual({ ids: [], reason: 'clear' });
        expect(api.cursorId).toBeNull();
    });

    it('toggles on a plain click while the host says so (touch selection mode)', () => {
        mount(<Harness toggles out={capture} />);
        clickRow(1);
        clickRow(3);
        expect(last()).toEqual({ ids: [1, 3], reason: 'toggle' });
    });

    it('moves with the arrows, extends with Shift, jumps with Home and End, moves the cursor alone with Ctrl', () => {
        mount(<Harness out={capture} />);
        clickRow(2);
        press('ArrowDown');
        expect(last()).toEqual({ ids: [3], reason: 'keyboard' });
        press('ArrowDown', { shiftKey: true });
        expect(last()).toEqual({ ids: [3, 4], reason: 'range' });
        press('End');
        expect(last()).toEqual({ ids: [5], reason: 'keyboard' });
        press('Home', { shiftKey: true });
        expect(last()).toEqual({ ids: [1, 2, 3, 4, 5], reason: 'range' });
        const count = log.length;
        press('ArrowUp', { ctrlKey: true });
        expect(log.length).toBe(count);
        expect(api.cursorId).toBe(1);
    });

    it('leaves Alt+arrow to history navigation', () => {
        mount(<Harness out={capture} />);
        clickRow(2);
        const count = log.length;
        press('ArrowDown', { altKey: true });
        expect(log.length).toBe(count);
    });

    it('adds the cursor with Space, selects all with Ctrl+A, opens with Enter and deletes with Delete', () => {
        mount(<Harness out={capture} />);
        clickRow(1);
        press('ArrowDown', { ctrlKey: true });
        press(' ');
        expect(last()).toEqual({ ids: [1, 2], reason: 'add' });
        press('a', { ctrlKey: true });
        expect(last()).toEqual({ ids: [1, 2, 3, 4, 5], reason: 'all' });
        press('Enter');
        expect(opened).toEqual([5]);
        press('Enter', { altKey: true });
        expect(opened).toEqual([5]);
        press('Delete', { shiftKey: true });
        expect(deleted).toEqual([{ ids: [1, 2, 3, 4, 5], permanent: true }]);
    });

    it('clears on a mouse down on empty space', () => {
        mount(<Harness out={capture} />);
        clickRow(2);
        act(() => {
            host.querySelector('.empty')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
        });
        expect(last()).toEqual({ ids: [], reason: 'clear' });
    });

    it('lets go of a file that is gone, and takes a placement from the host', () => {
        mount(<Harness out={capture} />);
        clickRow(4);
        act(() => api.forget(4));
        expect(api.cursorId).toBeNull();
        act(() => api.place(files[1], files[0]));
        expect(api.cursorId).toBe(2);
        press('ArrowDown', { shiftKey: true });
        expect(last()).toEqual({ ids: [1, 2, 3], reason: 'range' });
    });
});
