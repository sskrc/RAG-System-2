// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../../../chat/chatTypes';
import type { ChatWorkspaceProps } from '../../../chat/chatWorkspace';
import { fakeChatHost } from '../../../chat/testing/fakeChatHost';
import { fakeChatTransport } from '../../../chat/testing/fakeChatTransport';
import { WithChatHost } from '../../../chat/testing/WithChatHost';
import type { TextEdit, TweakValues } from '../designEdits';

// feature-gaps-2026-12-28.md: words typed over and tweaks not kept yet were
// dropped by a click elsewhere, left out of two ways of saving, not drawn when
// the canvas came back, and put onto the AI's next version.

vi.mock('react-i18next', () => {
    const t = (key: string, values?: object) => (values ? `${key} ${JSON.stringify(values)}` : key);
    return { useTranslation: () => ({ t, i18n: { language: 'ja' } }) };
});

/** The canvas as the area gives it its page; the test makes the changes the user would in it. */
const canvas = vi.hoisted(() => ({ html: '', documents: [] as string[], onEdit: (() => undefined) as (edit: unknown) => void }));
vi.mock('../DesignCanvas', () => ({
    VIEWPORT_WIDTHS: { desktop: 1280, tablet: 834, mobile: 390 },
    default: ({ html, onEdit }: { html: string; onEdit: (edit: TextEdit) => void; tweaks: TweakValues }) => {
        if (canvas.documents.at(-1) !== html) canvas.documents.push(html);
        Object.assign(canvas, { html, onEdit });
        return <div data-testid="canvas" />;
    },
}));
vi.mock('../../FileExplorer/Preview/textEditorModule', () => ({
    loadTextEditor: async () => ({ default: ({ value }: { value: string }) => <pre data-testid="code">{value}</pre> }),
}));
const api = vi.hoisted(() => ({ saveDesignVersion: vi.fn(), exportDesign: vi.fn() }));
vi.mock('../designApi', () => api);

import DesignWorkspace from '../DesignWorkspace';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const pageOf = (id: string) => `<!DOCTYPE html><html><head></head><body><h1>元の題</h1><p>${id}</p></body></html>`;
const made = (id: string, source?: string): Message => ({
    role: 'assistant',
    content: '',
    toolTrace: [{ type: 'tool_result', tool: source ? 'design_update' : 'design_create', call_id: id, simulation: { id, title: id, size: 1, ...(source ? { source } : {}) } }],
});
const EDIT: TextEdit = { selector: 'h1', before: '元の題', after: '新しい題' };

let host: HTMLElement;
let root: Root;
const saveAttachment = vi.fn(async (_id: string, place: string) => ({ place }));
const onClose = vi.fn();
const notify = vi.fn();
const transport = fakeChatTransport({
    readUrl: async (url) => new TextEncoder().encode(pageOf(url.split('/').at(-1)!)).buffer as ArrayBuffer,
    saveAttachment: saveAttachment as never,
});
const chatHost = fakeChatHost({
    PlacePicker: (({ onPick }: { onPick: (picked: { place: string }) => void }) => <button type="button" onClick={() => onPick({ place: '/files' })}>pick</button>) as never,
});

const draw = async (props: Partial<ChatWorkspaceProps> = {}) => {
    const area: ReactNode = (
        <DesignWorkspace
            sessionId="s1" messages={[made('a1'), made('a2', 'a1')]} loading={false} send={() => undefined} notify={notify}
            compact={false} focus={null} reload={() => undefined} onClose={onClose} {...props}
        />
    );
    await act(async () => root.render(<WithChatHost host={chatHost} transport={transport}>{area}</WithChatHost>));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};
const button = (name: string) => {
    const found = [...document.querySelectorAll('button')].find((one) => one.getAttribute('aria-label') === name || one.textContent === name);
    if (!found) throw new Error(`no button "${name}"`);
    return found;
};
const press = async (name: string) => {
    await act(async () => button(name).click());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};
const edit = () => act(async () => canvas.onEdit(EDIT));
const asked = () => document.querySelector('[role="alertdialog"]') !== null;
const onShow = () => /<p>(\w+)<\/p>/.exec(canvas.html)?.[1];

beforeEach(async () => {
    Object.assign(canvas, { html: '', documents: [] });
    vi.clearAllMocks();
    api.saveDesignVersion.mockResolvedValue({ id: 'a3' });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await draw();
});

afterEach(() => {
    act(() => root.unmount());
    host.remove();
});

describe('the changes not kept as a version yet', () => {
    it('are asked about before another version is shown, and stay when the user goes back', async () => {
        await edit();
        await press('design.versionOlder');
        expect(asked()).toBe(true);
        expect(onShow()).toBe('a2');
        await press('design.leave.cancel');
        expect([asked(), onShow()]).toEqual([false, 'a2']);
        expect(document.body.textContent).toContain('design.edit.pending');
        await press('design.versionOlder');
        await press('design.leave.confirm');
        expect([asked(), onShow()]).toEqual([false, 'a1']);
        expect(canvas.html).toContain('元の題');
        expect(document.body.textContent).not.toContain('design.edit.pending');
    });

    it('are asked about before the area closes; without any it closes at once', async () => {
        await edit();
        await press('design.close');
        expect(onClose).not.toHaveBeenCalled();
        await press('design.leave.confirm');
        expect(onClose).toHaveBeenCalledTimes(1);
        await press('design.edit.drop');
        await press('design.close');
        expect(onClose).toHaveBeenCalledTimes(2);
    });

    it('are asked about when the thread asks for another page', async () => {
        await edit();
        await draw({ focus: { id: 'a1', at: 1 } });
        expect([asked(), onShow()]).toEqual([true, 'a2']);
        await press('design.leave.confirm');
        expect(onShow()).toBe('a1');
    });

    it('keep the version they were made on when the AI makes another, until they are dropped', async () => {
        await edit();
        const more = { messages: [made('a1'), made('a2', 'a1'), made('a3', 'a2'), made('b1')] };
        await draw(more);
        expect(onShow()).toBe('a2');
        await press('design.edit.keep');
        expect(api.saveDesignVersion.mock.calls[0][1]).toMatchObject({ source: 'a2', made: 'edit' });
        // Kept: the newest is shown again.
        expect(onShow()).toBe('b1');
    });

    it('do not draw the canvas again as they are made, and are on it when it comes back from the code', async () => {
        await edit();
        expect(canvas.documents).toHaveLength(1);
        await press('design.view.code');
        expect(document.querySelector('[data-testid="code"]')?.textContent).toContain('新しい題');
        await press('design.view.code');
        expect(canvas.html).toContain('新しい題');
    });

    it('are in the HTML saved on the device', async () => {
        const saved: Blob[] = [];
        const { createObjectURL, revokeObjectURL } = URL;
        Object.assign(URL, { createObjectURL: (file: Blob) => { saved.push(file); return 'blob:x'; }, revokeObjectURL: () => undefined });
        const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
        const textOf = (file: Blob) => new Promise<string>((resolve) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.readAsText(file);
        });
        await press('design.download');
        await edit();
        await press('design.download');
        // Nothing changed: the page as it was written.
        expect(await textOf(saved[0])).toBe(pageOf('a2'));
        expect(await textOf(saved[1])).toContain('新しい題');
        click.mockRestore();
        Object.assign(URL, { createObjectURL, revokeObjectURL });
    });

    it('are kept as a version first when saved to a folder, and that version is saved', async () => {
        await edit();
        await press('design.saveToFolder');
        await press('pick');
        expect(api.saveDesignVersion.mock.calls[0][1].html).toContain('新しい題');
        expect(saveAttachment.mock.calls[0].slice(0, 2)).toEqual(['a3', '/files']);
    });

    it('save nothing to the folder when they could not be kept', async () => {
        api.saveDesignVersion.mockRejectedValue(new Error('no'));
        await edit();
        await press('design.saveToFolder');
        await press('pick');
        expect(saveAttachment).not.toHaveBeenCalled();
        expect(notify.mock.calls.flat().join()).toContain('design.edit.saveFailed');
        expect(document.body.textContent).toContain('design.edit.pending');
    });

    it('hold the folder button while an answer is written, with why', async () => {
        await draw({ loading: true });
        expect(button('design.saveToFolder').disabled).toBe(false);
        await edit();
        expect(button('design.saveToFolder').disabled).toBe(true);
        expect(button('design.saveToFolder').title).toBe('design.saveToFolderBusy');
    });
});
