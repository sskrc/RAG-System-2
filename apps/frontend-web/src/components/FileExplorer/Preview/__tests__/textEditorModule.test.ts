// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const loads = vi.fn();
vi.mock('../../Viewers/Code/TextEditor', () => {
    loads();
    return { default: () => null };
});

beforeEach(() => {
    loads.mockClear();
    vi.useFakeTimers();
});
afterEach(() => {
    vi.useRealTimers();
    vi.resetModules();
});

describe('preloadTextEditor (editor-open-speed-2026-12-15.md S2)', () => {
    it('loads the editor once the page is idle, once per page, and the lazy editor takes the same module', async () => {
        const { loadTextEditor, preloadTextEditorWhenIdle } = await import('../textEditorModule');
        preloadTextEditorWhenIdle();
        expect(loads).not.toHaveBeenCalled();
        await vi.runAllTimersAsync();
        expect(loads).toHaveBeenCalledTimes(1);

        preloadTextEditorWhenIdle();
        await vi.runAllTimersAsync();
        const editor = await loadTextEditor();
        expect(editor.default).toBeTypeOf('function');
        expect(loads).toHaveBeenCalledTimes(1);
    });

    it('does nothing when cancelled before the page is idle', async () => {
        const { preloadTextEditorWhenIdle } = await import('../textEditorModule');
        const cancel = preloadTextEditorWhenIdle();
        cancel();
        await vi.runAllTimersAsync();
        expect(loads).not.toHaveBeenCalled();
    });
});
