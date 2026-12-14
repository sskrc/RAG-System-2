// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useChatFilePreview } from '../useChatFilePreview';
import { WithChatHost } from '../testing/WithChatHost';
import { fakeChatHost } from '../testing/fakeChatHost';
import type { ChatAttachment } from '../chatTypes';

// The chat's player's place in a sound, handed to the app's viewer and back (chat-mini-player-seamless-2026-12-15.md).

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sound = (id: string): ChatAttachment => ({ id, kind: 'audio', name: `${id}.mp3`, mime: 'audio/mpeg', size: 10, previewUrl: `/files/${id}` } as ChatAttachment);

let host: HTMLElement;
let root: Root;
// What the hook gave on its last render.
const seen: { current: ReturnType<typeof useChatFilePreview> | null } = { current: null };

const Probe = () => {
    const value = useChatFilePreview();
    useEffect(() => {
        seen.current = value;
    });
    return null;
};

beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root.render(<WithChatHost host={{ ...fakeChatHost(), AttachmentPreview: () => null }}><Probe /></WithChatHost>));
});

afterEach(() => {
    act(() => root.unmount());
    host.remove();
});

describe('a sound handed to the app\'s viewer', () => {
    it('goes to the viewer with where it was, and comes back as the viewer left it', () => {
        const onLeave = vi.fn();
        const one = sound('one');
        act(() => seen.current!.openAttachment(one, [one], { seconds: 12, playing: true, onLeave }));
        const playback = seen.current!.attachment!.playback!;
        expect(playback).toMatchObject({ seconds: 12, playing: true });
        playback.onLeave({ seconds: 30, playing: true });
        expect(onLeave).toHaveBeenCalledWith({ seconds: 30, playing: true });
    });

    it('takes the place back but does not play on behind the viewer once it paged to another file', () => {
        const onLeave = vi.fn();
        const [one, two] = [sound('one'), sound('two')];
        act(() => seen.current!.openAttachment(one, [one, two], { seconds: 5, playing: true, onLeave }));
        const playback = seen.current!.attachment!.playback!;
        act(() => seen.current!.move(1));
        expect(seen.current!.attachment!.attachment.id).toBe('two');
        expect(seen.current!.attachment!.playback).toBeUndefined();
        playback.onLeave({ seconds: 9, playing: true });
        expect(onLeave).toHaveBeenCalledWith({ seconds: 9, playing: false });
    });
});
