// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { useChatComposer, type ChatComposerState } from '../useChatComposer';
import { fakeChatTransport } from '../testing/fakeChatTransport';
import { WithChatHost } from '../testing/WithChatHost';
import type { ChatFileUpload } from '../chatSessionsApi';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// A `.webm` of sound alone: the browser calls it `video/webm` by its name, the server reads its
// tracks and says it is a sound (webm-audio-only-2026-12-15.md). The card shows what the server says.
describe('a recording the server reads as another kind than the browser named', () => {
    it('is shown as the kind the server says', async () => {
        const seen: { composer: ChatComposerState | null } = { composer: null };
        const Probe = () => {
            const composer = useChatComposer();
            useEffect(() => {
                seen.composer = composer;
            });
            return null;
        };
        const uploaded: ChatFileUpload = {
            upload_id: 'u1', name: 'song.webm', mime: 'audio/webm', size: 4, kind: 'audio', duration: 3, has_video: false,
        };
        const transport = fakeChatTransport({
            uploadFile: () => Promise.resolve(uploaded),
            uploadStatus: () => new Promise(() => {}),
        });
        const root = createRoot(document.createElement('div'));
        act(() => root.render(<WithChatHost transport={transport}><Probe /></WithChatHost>));
        const file = new File([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3])], 'song.webm', { type: 'video/webm' });
        await act(async () => {
            await seen.composer!.attachFiles([file]);
        });
        await act(async () => {
            await Promise.resolve();
        });
        const [attachment] = seen.composer!.attachments;
        expect(attachment).toMatchObject({ kind: 'audio', mime: 'audio/webm', uploadState: 'uploaded' });
        act(() => root.unmount());
    });
});
