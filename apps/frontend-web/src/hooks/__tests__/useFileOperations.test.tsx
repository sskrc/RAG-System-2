// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Inode } from '../../types';
import type { ShortcutScopeHandle } from '../../shortcuts';
import { BATCH_MOVE_MAX_INOS } from '../batchCopy';
import { useFileOperations, type LeftOut } from '../useFileOperations';
import { useExplorerClipboard } from '../../components/FileExplorer/utils/useExplorerClipboard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const post = vi.fn();
vi.mock('react-i18next', () => {
    const t = (key: string) => key;
    return { useTranslation: () => ({ t }) };
});
vi.mock('../../contexts/FileUploadContext', () => ({ useFileUploadActions: () => ({ handleDelete: vi.fn() }) }));
vi.mock('../useItemDownload', () => ({ useItemDownload: () => ({ downloadLoading: false, handleDownload: vi.fn() }) }));
vi.mock('../../utils/clipboard', () => ({ copyTextToClipboard: async () => true }));
vi.mock('../../lib/api', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../lib/api')>()),
    apiClient: { post: (...args: unknown[]) => post(...args) },
}));

const file = (id: number) => ({ id, name: `n${id}` }) as Inode;
const skipped = (ino: number) => ({ ino, name: `n${ino}`, reason: 'name_taken' });
const scope = { isBlocked: () => false } as unknown as ShortcutScopeHandle;

interface Out {
    operations: ReturnType<typeof useFileOperations>;
    cutCopyPaste: ReturnType<typeof useExplorerClipboard>;
    selected: Inode[];
}
let out: Out;
const onLeftOut = vi.fn<(left: LeftOut) => void>();
const Harness = ({ initial, give }: { initial: Inode[]; give: (value: Out) => void }) => {
    const [selected, setSelected] = useState(initial);
    const operations = useFileOperations({ currentIno: 9, setSelectedFiles: setSelected, onNameConflict: () => {}, onLeftOut });
    const cutCopyPaste = useExplorerClipboard({
        selection: () => selected,
        currentIno: () => 9,
        move: operations.handleBatchMove,
        copy: operations.handleBatchCopy,
        reload: () => {},
        upload: async () => {},
        scope,
        refocus: () => {},
    });
    give({ operations, cutCopyPaste, selected });
    return null;
};

let host: HTMLDivElement;
let root: Root;
const mount = (initial: Inode[]) => act(async () => root.render(<Harness initial={initial} give={(value) => { out = value; }} />));
const sent = (call: number) => (post.mock.calls[call][1] as { inos: number[] }).inos;

beforeEach(() => {
    post.mockReset();
    onLeftOut.mockReset();
    vi.stubGlobal('alert', vi.fn());
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    host = document.createElement('div');
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

// feature-gaps-2026-12-28.md 18: a move that left items behind passed for a whole one.
describe('a move that leaves items behind', () => {
    it('gathers them over the requests, keeps them selected and tells which', async () => {
        const inos = Array.from({ length: BATCH_MOVE_MAX_INOS + 2 }, (_, index) => index + 1);
        post.mockResolvedValueOnce({ data: { moved_count: 999, skipped: [skipped(3)] } })
            .mockResolvedValueOnce({ data: { moved_count: 1, skipped: [skipped(1002)] } });
        await mount(inos.map(file));
        let left: number[] = [];
        await act(async () => { left = await out.operations.handleBatchMove(inos, 9); });
        expect(left).toEqual([3, 1002]);
        expect(out.selected.map((item) => item.id)).toEqual([3, 1002]);
        expect(onLeftOut).toHaveBeenCalledWith({ action: 'move', total: inos.length, items: [skipped(3), skipped(1002)] });
    });

    it('counts what was in a request that failed as not moved', async () => {
        const inos = Array.from({ length: BATCH_MOVE_MAX_INOS + 2 }, (_, index) => index + 1);
        post.mockResolvedValueOnce({ data: { moved_count: 1000, skipped: [] } }).mockRejectedValueOnce(new Error('down'));
        await mount(inos.map(file));
        await act(async () => { await out.operations.handleBatchMove(inos, 9); });
        expect(out.selected.map((item) => item.id)).toEqual([1001, 1002]);
        expect(alert).toHaveBeenCalledTimes(1);
        expect(onLeftOut).not.toHaveBeenCalled();
    });

    it('selects nothing and says nothing when all went', async () => {
        post.mockResolvedValue({ data: { moved_count: 2, skipped: [] } });
        await mount([file(1), file(2)]);
        await act(async () => { await out.operations.handleBatchMove([1, 2], 9); });
        expect(out.selected).toEqual([]);
        expect(onLeftOut).not.toHaveBeenCalled();
    });

    it('keeps only the rest cut', async () => {
        const paste = () => act(async () => { window.dispatchEvent(new Event('paste')); });
        post.mockResolvedValueOnce({ data: { moved_count: 1, skipped: [skipped(2)] } })
            .mockResolvedValueOnce({ data: { moved_count: 1, skipped: [] } });
        await mount([file(1), file(2)]);
        await act(async () => out.cutCopyPaste.takeSelection('cut'));
        await paste();
        expect(sent(0)).toEqual([1, 2]);
        await paste();
        expect(sent(1)).toEqual([2]);
        await paste();
        expect(post).toHaveBeenCalledTimes(2);
    });
});

it('a copy that leaves items out selects the copies and tells which were not copied', async () => {
    post.mockResolvedValue({ data: { copied_count: 1, copied: [file(11)], skipped: [skipped(2)] } });
    await mount([file(1), file(2)]);
    await act(async () => { await out.operations.handleBatchCopy([1, 2], 9); });
    expect(out.selected.map((item) => item.id)).toEqual([11]);
    expect(onLeftOut).toHaveBeenCalledWith({ action: 'copy', total: 2, items: [skipped(2)] });
});
