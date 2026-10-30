// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { usePreviewText } from '../usePreviewText';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Text = ReturnType<typeof usePreviewText>;

/** The hook for one file the test names, with the file's write as `writeText`. */
const mount = (writeText: (content: string) => Promise<boolean>) => {
    const seen: { text: Text | null } = { text: null };
    const Probe = ({ contentKey }: { contentKey: string }) => {
        const text = usePreviewText({
            contentKey,
            contentUrl: `/content/${contentKey}`,
            // Like an Office document or a diagram: the preview reads no text.
            head: null,
            headFailed: false,
            wantsText: false,
            writeText,
            otherLoading: false,
        });
        useEffect(() => {
            seen.text = text;
        });
        return null;
    };
    const root = createRoot(document.createElement('div'));
    const render = (contentKey: string) => act(() => root.render(<Probe contentKey={contentKey} />));
    const text = () => {
        if (!seen.text) throw new Error('not rendered');
        return seen.text;
    };
    return { render, text };
};

describe('usePreviewText: saving goes through what registered (AR-81)', () => {
    it('has no save while nothing registered, even with the caller\'s save at hand', async () => {
        const onSave = vi.fn(async () => true);
        const { render, text } = mount(onSave);
        render('office');
        // A viewer reported unsaved changes (Collabora, a diagram).
        await act(async () => text().setIsDirty(true));
        expect(text().canSave).toBe(false);
        expect(await text().save()).toBe(false);
        // The file's write writes the text the preview read: none, here.
        expect(onSave).not.toHaveBeenCalled();
    });

    it('runs the registered save, and only for the file it registered for', async () => {
        const onSave = vi.fn(async () => true);
        const { render, text } = mount(onSave);
        render('score');
        const viewerSave = vi.fn(async () => true);
        let undo = () => {};
        await act(async () => {
            undo = text().registerSaveHandler(viewerSave);
        });
        expect(text().canSave).toBe(true);
        expect(await text().save()).toBe(true);
        expect(viewerSave).toHaveBeenCalledTimes(1);
        expect(onSave).not.toHaveBeenCalled();

        // The next file starts with nothing to save.
        render('next');
        expect(text().canSave).toBe(false);
        // The previous viewer's late undo does not take the next file's save.
        const nextSave = vi.fn(async () => true);
        await act(async () => {
            text().registerSaveHandler(nextSave);
        });
        await act(async () => undo());
        expect(text().canSave).toBe(true);
        expect(await text().save()).toBe(true);
        expect(nextSave).toHaveBeenCalledTimes(1);
    });

    it('writes the edited text once the text editor registers its save', async () => {
        const onSave = vi.fn(async (content: string) => content.length > 0);
        const { render, text } = mount(onSave);
        render('notes');
        await act(async () => {
            text().registerSaveHandler(text().saveText);
        });
        await act(async () => text().onEditorChange('edited', { source: 'local' }));
        expect(text().isDirty).toBe(true);
        await act(async () => {
            expect(await text().save()).toBe(true);
        });
        expect(onSave).toHaveBeenCalledWith('edited');
        expect(text().isDirty).toBe(false);
    });
});
