// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import type { ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import MessageAttachments from '../MessageAttachments';
import type { ChatAttachment } from '../chatTypes';
import type { ChatHost } from '../chatHost';
import { fakeChatHost } from '../testing/fakeChatHost';
import { fakeChatTransport } from '../testing/fakeChatTransport';
import { WithChatHost } from '../testing/WithChatHost';

// yue2-music-backends-2026-10-29.md §6: a score a generation made has a
// "score" button that opens it in the score viewer; other files do not.

const score: ChatAttachment = {
    id: 'a-1',
    kind: 'document',
    name: 'song.abc',
    mime: 'text/vnd.abc',
    size: 812,
    previewUrl: '/api/app/chat/attachments/a-1',
};
const notes: ChatAttachment = { ...score, id: 'a-2', name: 'notes.pdf', mime: 'application/pdf' };

describe('MessageAttachments', () => {
    let container: HTMLDivElement;
    let root: Root;

    const show = (ui: ReactElement, host: ChatHost = fakeChatHost()) => act(() => root.render(<WithChatHost host={host}>{ui}</WithChatHost>));
    // An app that gives a picker of a place: the chat offers to save a file of the conversation into it.
    const withPicker = fakeChatHost({ PlacePicker: () => null });

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        container = document.createElement('div');
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
    });

    const scoreButtons = () => Array.from(container.querySelectorAll('button')).filter((button) => button.textContent?.includes('chat.attachments.score'));

    it('opens a score in the score viewer', () => {
        const onOpen = vi.fn();
        show(<MessageAttachments items={[score, notes]} onOpenAttachment={onOpen} />);
        const buttons = scoreButtons();
        expect(buttons).toHaveLength(1);
        act(() => buttons[0].click());
        expect(onOpen).toHaveBeenCalledWith(score, [score]);
    });

    // chat-attachment-viewer-2026-11-24.md: in an app that gives a viewer of the
    // conversation's files, every file that can be read whole opens in it (the
    // score too), and the files of the list page through one another.
    it("opens every readable file in the app's viewer when the app gives one", () => {
        const onOpen = vi.fn();
        const picture: ChatAttachment = { ...score, id: 'p-1', kind: 'image', name: 'chart.png', mime: 'image/png', previewUrl: '/api/app/chat/attachments/p-1' };
        const pasted: ChatAttachment = { ...notes, previewUrl: undefined, dataUrl: undefined };
        show(<MessageAttachments items={[picture, score, pasted]} onOpenAttachment={onOpen} />, fakeChatHost({ AttachmentPreview: () => null }));
        expect(scoreButtons()).toHaveLength(0);
        const opens = Array.from(container.querySelectorAll('button')).filter((button) => button.title.includes('chat.attachments.openTitle'));
        expect(opens).toHaveLength(2);
        act(() => opens[0].click());
        expect(onOpen).toHaveBeenLastCalledWith(picture, [picture, score]);
        act(() => opens[1].click());
        expect(onOpen).toHaveBeenLastCalledWith(score, [picture, score]);
    });

    it("shows a MIDI file as a file the app's viewer opens, not as a recording (chat-midi-not-a-recording-2026-12-14.md)", () => {
        const onOpen = vi.fn();
        // As the server gives a transcription's MIDI back: a document of an audio/* type.
        const midi: ChatAttachment = { ...score, id: 'm-1', name: 'score-1.mid', mime: 'audio/midi', previewUrl: '/api/app/chat/attachments/m-1' };
        const wav: ChatAttachment = { ...score, id: 'w-1', name: 'music-1.wav', mime: 'audio/wav', previewUrl: '/api/app/chat/attachments/w-1' };
        show(<MessageAttachments items={[midi, wav]} onOpenAttachment={onOpen} />, fakeChatHost({ AttachmentPreview: () => null }));
        expect(container.querySelectorAll('audio')).toHaveLength(1);
        expect(container.querySelector('audio')?.getAttribute('src')).toBe(wav.previewUrl);
        const opens = Array.from(container.querySelectorAll('button')).filter((button) => button.title === 'chat.attachments.openTitle' || button.title.includes('score-1.mid'));
        expect(opens.length).toBeGreaterThan(0);
        act(() => opens[0].click());
        expect(onOpen.mock.calls[0][0]).toBe(midi);
    });

    it('offers nothing where no viewer is wired', () => {
        show(<MessageAttachments items={[score]} />);
        expect(scoreButtons()).toHaveLength(0);
    });

    it("shows no size for a job's file, which comes by its id alone", () => {
        const filed: ChatAttachment = { ...score, id: 'u-score', size: 0, appFileId: 'u-score', previewUrl: '/api/app/files/u-score' };
        show(<MessageAttachments items={[filed]} onOpenAttachment={() => undefined} />);
        expect(container.textContent).not.toContain('0 B');
        expect(scoreButtons()).toHaveLength(1);
    });

    // chat-files-2026-10-30.md U6c: in an app that gives a picker of a place,
    // every file the server holds for the conversation can be saved into the
    // app; a file of the app's, one still in the composer and a camera frame's
    // marker cannot. An app with no picker is offered no saving at all.
    const saveButtons = () => Array.from(container.querySelectorAll('button')).filter((button) => button.getAttribute('aria-label')?.includes('chat.attachments.save'));

    it('offers "save to folder" on each file the server holds, and only on those', () => {
        const picture: ChatAttachment = { ...score, id: 'p-1', kind: 'image', name: 'chart.png', mime: 'image/png', previewUrl: '/api/app/chat/attachments/p-1' };
        const filed: ChatAttachment = { ...score, id: 'u-score', appFileId: 'u-score', previewUrl: '/api/app/files/u-score' };
        const composing: ChatAttachment = { ...notes, id: 'local-1', previewUrl: undefined };
        const marker: ChatAttachment = { id: 'm-1', kind: 'text', name: 'camera-frame', mime: 'application/x-camera-frame', size: 0, previewUrl: '/api/app/chat/attachments/m-1' };
        const held: ChatAttachment = { ...notes, previewUrl: '/api/app/chat/attachments/a-2' };
        show(<MessageAttachments items={[picture, score, held, filed, composing, marker]} />, withPicker);
        expect(saveButtons()).toHaveLength(3);
        show(<MessageAttachments items={[filed, composing, marker]} />, withPicker);
        expect(saveButtons()).toHaveLength(0);
        show(<MessageAttachments items={[picture, score, held]} />);
        expect(saveButtons()).toHaveLength(0);
    });

    // chat-camera-text-2026-10-30.md: the words a camera frame showed are
    // folded under its marker, and the user can delete them.
    it('folds the words of a camera frame under its marker and deletes them on request', async () => {
        const marker: ChatAttachment = { id: 'm-9', kind: 'text', name: 'camera-frame', mime: 'application/x-camera-frame', size: 0, content: '机の上に赤いマグカップ' };
        const onDelete = vi.fn(() => Promise.resolve());
        show(<MessageAttachments items={[marker]} onDeleteCameraWords={onDelete} />);
        expect(container.querySelector('details')?.textContent).toContain('机の上に赤いマグカップ');
        const button = container.querySelector('button[aria-label="chat.camera.wordsDelete"]') as HTMLButtonElement;
        await act(async () => button.click());
        expect(onDelete).toHaveBeenCalledWith('m-9');

        // Without words there is nothing folded and nothing to delete; while a turn is read, the words show without the button.
        show(<MessageAttachments items={[{ ...marker, content: undefined }]} onDeleteCameraWords={onDelete} />);
        expect(container.querySelector('details')).toBeNull();
        expect(container.querySelector('button')).toBeNull();
        show(<MessageAttachments items={[marker]} />);
        expect(container.querySelector('details')).not.toBeNull();
        expect(container.querySelector('button')).toBeNull();
    });

    it('uses attachmentPreviewUrl for inline image preview while keeping attachmentUrl for download', () => {
        const picture: ChatAttachment = { ...score, id: 'p-1', kind: 'image', name: 'generated.png', mime: 'image/png', previewUrl: '/api/app/chat/attachments/p-1' };
        const transport = fakeChatTransport({
            attachmentPreviewUrl: (id) => `/api/app/chat/attachments/${id}?preview=1`,
        });
        act(() => root.render(
            <WithChatHost host={fakeChatHost()} transport={transport}>
                <MessageAttachments items={[picture]} />
            </WithChatHost>,
        ));
        const img = container.querySelector('img') as HTMLImageElement | null;
        const download = container.querySelector('a[download="generated.png"]') as HTMLAnchorElement | null;
        expect(img?.getAttribute('src')).toBe('/api/app/chat/attachments/p-1?preview=1');
        expect(download?.getAttribute('href')).toBe('/api/app/chat/attachments/p-1');
    });
});
