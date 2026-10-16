// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Inode } from '../../../../types';
import Breadcrumbs from '../../Components/Breadcrumbs';
import { isInternalDrag } from '../droppedFiles';
import { beginRowDrag, draggedRowInos, resetRowDragForTest } from '../internalRowDrag';
import { useFolderDropTargets } from '../useFolderDropTargets';

// security-review-fixes-2026-10-12.md SE-49: a drop that carries application/json
// but whose drag did not start on a row of this document (another window's
// page, a sandboxed frame) must not move the inode numbers it names.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const foreignTransfer = (types: string[], json: string) => ({
    types,
    getData: (type: string) => (type === 'application/json' ? json : ''),
    items: [],
}) as unknown as DataTransfer;

const fakeEvent = (dataTransfer: DataTransfer) => ({
    dataTransfer,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
}) as unknown as React.DragEvent;

type Api = ReturnType<typeof useFolderDropTargets>;

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
    if (root) act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
});

const mountTargets = (onDropToFolder: (inos: number[], f: Inode) => void, onDropToCurrent: (inos: number[]) => void) => {
    const held: { api?: Api } = {};
    const sink = (a: Api) => { held.api = a; };
    const Probe = ({ out }: { out: (a: Api) => void }) => {
        const a = useFolderDropTargets({ onOpenFolder: () => {}, onDropToFolder, onDropToCurrent });
        useEffect(() => out(a));
        return null;
    };
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root?.render(<Probe out={sink} />));
    return held;
};

describe('a drop from outside this document (SE-49)', () => {
    it('does not move the inodes named by a foreign application/json drop onto the list or a folder', () => {
        const onDropToFolder = vi.fn();
        const onDropToCurrent = vi.fn();
        const held = mountTargets(onDropToFolder, onDropToCurrent);
        const folder = { id: 7, kind: 'Directory' } as unknown as Inode;

        const container = fakeEvent(foreignTransfer(['application/json'], '[11,12]'));
        act(() => held.api?.handleContainerDrop(container));
        const row = fakeEvent(foreignTransfer(['application/json'], '[21,22]'));
        act(() => held.api?.handleDrop(row, folder));

        expect(onDropToCurrent).not.toHaveBeenCalled();
        expect(onDropToFolder).not.toHaveBeenCalled();
    });

    it('does not accept a foreign application/json drag over the list', () => {
        const held = mountTargets(vi.fn(), vi.fn());
        const over = fakeEvent(foreignTransfer(['application/json'], '[1]'));
        act(() => held.api?.handleContainerDragOver(over));
        expect(over.preventDefault).not.toHaveBeenCalled();
    });

    it('does not move anything when a breadcrumb receives the same drop, whatever types says', () => {
        const onDropToFolder = vi.fn();
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        act(() => root?.render(
            <Breadcrumbs pathStack={[{ id: 5, name: 'docs' }]} onNavigate={() => {}} onDropToFolder={onDropToFolder} />,
        ));
        const crumb = host.querySelector('[data-touch-drop-ino]');
        expect(crumb).not.toBeNull();
        for (const types of [['application/json'], ['text/plain']]) {
            const drop = new Event('drop', { bubbles: true, cancelable: true });
            Object.defineProperty(drop, 'dataTransfer', { value: foreignTransfer(types, '[41,42]') });
            act(() => { crumb?.dispatchEvent(drop); });
        }
        expect(onDropToFolder).not.toHaveBeenCalled();
    });
});

describe('a row drag that started in this document (SE-49)', () => {
    const storeTransfer = () => {
        const store: Record<string, string> = {};
        return {
            get types() { return Object.keys(store); },
            setData: (type: string, value: string) => { store[type] = value; },
            getData: (type: string) => store[type] ?? '',
            items: [],
        } as unknown as DataTransfer;
    };

    afterEach(() => resetRowDragForTest());

    it('still moves the recorded rows onto the list, a folder and a breadcrumb', () => {
        const onDropToFolder = vi.fn();
        const onDropToCurrent = vi.fn();
        const held = mountTargets(onDropToFolder, onDropToCurrent);
        const folder = { id: 7, kind: 'Directory' } as unknown as Inode;

        const dt = storeTransfer();
        beginRowDrag([3, 4], dt);
        const over = fakeEvent(dt);
        act(() => held.api?.handleContainerDragOver(over));
        expect(over.preventDefault).toHaveBeenCalled();
        act(() => held.api?.handleContainerDrop(fakeEvent(dt)));
        expect(onDropToCurrent).toHaveBeenCalledWith([3, 4]);
        act(() => held.api?.handleDrop(fakeEvent(dt), folder));
        expect(onDropToFolder).toHaveBeenCalledWith([3, 4], folder);
        expect(draggedRowInos(dt)).toEqual([3, 4]);
    });

    it('takes the inode list from the record, not from a payload that differs from it', () => {
        const dt = storeTransfer();
        beginRowDrag([3, 4], dt);
        // Another drag's payload arriving while the record is still there.
        expect(draggedRowInos(foreignTransfer(['application/json'], '[99]'))).toEqual([]);
        expect(draggedRowInos(dt)).toEqual([3, 4]);
    });

    it('forgets the record on dragend, on a later dragstart and after a drop', async () => {
        const dt = storeTransfer();
        beginRowDrag([3], dt);
        window.dispatchEvent(new Event('dragend'));
        expect(isInternalDrag(dt)).toBe(false);

        beginRowDrag([3], dt);
        window.dispatchEvent(new Event('dragstart'));
        expect(isInternalDrag(dt)).toBe(false);

        beginRowDrag([3], dt);
        window.dispatchEvent(new Event('drop'));
        expect(isInternalDrag(dt)).toBe(true);
        await new Promise((resolve) => setTimeout(resolve, 5));
        expect(isInternalDrag(dt)).toBe(false);
    });

    it('moves the recorded rows when a breadcrumb receives them', () => {
        const onDropToFolder = vi.fn();
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        act(() => root?.render(
            <Breadcrumbs pathStack={[{ id: 5, name: 'docs' }]} onNavigate={() => {}} onDropToFolder={onDropToFolder} />,
        ));
        const dt = storeTransfer();
        beginRowDrag([8, 5, 9], dt);
        const drop = new Event('drop', { bubbles: true, cancelable: true });
        Object.defineProperty(drop, 'dataTransfer', { value: dt });
        act(() => { host?.querySelector('[data-touch-drop-ino]')?.dispatchEvent(drop); });
        expect(onDropToFolder).toHaveBeenCalledWith([8, 9], 5);
    });
});
