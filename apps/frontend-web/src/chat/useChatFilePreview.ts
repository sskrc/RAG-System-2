import { useRef, useState } from 'react';
import useEventCallback from './ui/useEventCallback';
import type { AppFile, ChatAttachment } from './chatTypes';
import { previewableAppFiles } from './chatMessages';
import { attachmentViewUrl, isScoreAttachment } from './chatAttachments';
import { useChatHost, type ChatPlayback } from './chatHost';

interface ChatPreviewTarget {
    file: AppFile;
    /** The openable cards of the same message, so the overlay pages through them like the app's own list does. */
    siblings: AppFile[];
    index: number;
}

interface ChatAttachmentTarget {
    attachment: ChatAttachment;
    /** Where its bytes are read (`attachmentViewUrl`). */
    url: string;
    /** The files of the same list that open, paged through like the cards. */
    siblings: ChatAttachment[];
    index: number;
    /** The chat's player's place in the sound it opened from (chat-mini-player-seamless-2026-12-15.md). */
    playback?: ChatPlayback;
}

/**
 * What the chat lays over itself: a file of the app's that an answer pointed
 * at, open in the app's viewer (`ChatHost.FilePreview`); a file of the
 * conversation, open in the app's viewer of those (`ChatHost.AttachmentPreview`,
 * chat-attachment-viewer-2026-11-24.md); or, in an app with no such viewer, a
 * score (a music generation's `.abc`), open in the chat's own score viewer
 * (`ChatScoreDialog`).
 *
 * The overlay sits in the app's `BackLayer`, when it gives one, for as long as
 * `isOpen`, so Back closes the preview rather than leaving the chat; paging
 * keeps the overlay (and the layer). An app with no viewer opens no file: the
 * cards offer no click (`PresentedFiles`, `MessageAttachments`), and `open`
 * does nothing.
 */
export const useChatFilePreview = () => {
    const { FilePreview, AttachmentPreview } = useChatHost();
    const [target, setTarget] = useState<ChatPreviewTarget | null>(null);
    const [attachmentTarget, setAttachmentTarget] = useState<ChatAttachmentTarget | null>(null);
    const [score, setScore] = useState<ChatAttachment | null>(null);

    const open = useEventCallback((file: AppFile, items: AppFile[] = [file]) => {
        if (!FilePreview || file.kind === 'folder') return;
        const siblings = previewableAppFiles(items);
        const index = Math.max(0, siblings.indexOf(file));
        setScore(null);
        setAttachmentTarget(null);
        setTarget({ file, siblings, index });
    });

    // A sound handed over is handed back when the viewer closes; paged to another file, the chat's player
    // takes the place back but does not play on behind the viewer.
    const pagedRef = useRef(false);
    const handedBack = (playback: ChatPlayback): ChatPlayback => {
        pagedRef.current = false;
        return { ...playback, onLeave: (at) => playback.onLeave(pagedRef.current ? { ...at, playing: false } : at) };
    };

    // A file of the conversation opens in the app's viewer; without one, only
    // a score opens, read from where it is and drawn by the chat.
    const openAttachment = useEventCallback((attachment: ChatAttachment, items: ChatAttachment[] = [attachment], playback?: ChatPlayback) => {
        const url = attachmentViewUrl(attachment);
        if (AttachmentPreview && url) {
            const siblings = items.filter((item) => attachmentViewUrl(item) !== null);
            setTarget(null);
            setScore(null);
            setAttachmentTarget({ attachment, url, siblings, index: Math.max(0, siblings.indexOf(attachment)), playback: playback && handedBack(playback) });
            return;
        }
        // Not opened: the chat's player plays on where it was.
        playback?.onLeave({ seconds: playback.seconds, playing: playback.playing });
        if (isScoreAttachment(attachment) && attachment.previewUrl) {
            setTarget(null);
            setAttachmentTarget(null);
            setScore(attachment);
        }
    });

    const move = useEventCallback((delta: number) => {
        pagedRef.current = true;
        if (target) {
            const next = target.siblings[target.index + delta];
            if (next) open(next, target.siblings);
        } else if (attachmentTarget) {
            const next = attachmentTarget.siblings[attachmentTarget.index + delta];
            if (next) openAttachment(next, attachmentTarget.siblings);
        }
    });

    const reset = useEventCallback(() => {
        setTarget(null);
        setAttachmentTarget(null);
        setScore(null);
    });

    const paged = target ?? attachmentTarget;
    return {
        target,
        /** The file of the conversation that is open, if one is. */
        attachment: attachmentTarget,
        /** The score that is open, if one is. */
        score,
        open,
        openAttachment,
        move,
        hasPrev: Boolean(paged && paged.index > 0),
        hasNext: Boolean(paged && paged.index < paged.siblings.length - 1),
        /** Something is laid over the chat: a file, or the score. */
        isOpen: target !== null || attachmentTarget !== null || score !== null,
        reset,
    };
};
