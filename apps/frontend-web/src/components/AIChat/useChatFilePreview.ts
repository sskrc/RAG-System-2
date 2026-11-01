import { useRef, useState } from 'react';
import useEventCallback from '@rag-system/ui-kit/hooks/useEventCallback';
import type { Inode } from '../../types';
import type { ChatAttachment, PresentedFileItem } from './chatTypes';
import { previewablePresentedFiles, resolvePresentedFileInode } from './chatMessages';
import { useChatTransport } from './chatTransport';

interface ChatPreviewTarget {
    uuid: string;
    filename: string;
    inode?: Inode;
    /** The openable cards of the same message, so the overlay pages through them like the explorer does. */
    siblings: PresentedFileItem[];
    index: number;
    /** Open a video at this moment (a `video_frames` still was clicked). */
    videoStartMs?: number;
}

/**
 * A file the chat mentioned, open in the file preview over the chat; or a
 * score the chat kept (a music generation's `.abc` with no file of its own),
 * open in the score viewer over the chat (`ChatScoreDialog`).
 *
 * The overlay sits in the host's `BackLayer` for as long as `isOpen`, so Back
 * closes the preview rather than leaving the chat; paging keeps the overlay
 * (and the layer). Each open resolves the full inode first, so the overlay
 * takes the same path as the explorer's preview (storage mode, size, MIME,
 * preview URLs); a slower answer for an earlier click is dropped.
 */
export const useChatFilePreview = () => {
    const transport = useChatTransport();
    const [target, setTarget] = useState<ChatPreviewTarget | null>(null);
    const [score, setScore] = useState<ChatAttachment | null>(null);
    const requestSeqRef = useRef(0);

    const openResolved = (uuid: string, build: (inode: Inode | undefined) => ChatPreviewTarget) => {
        const requestSeq = ++requestSeqRef.current;
        void resolvePresentedFileInode(transport, uuid).then((inode) => {
            if (requestSeqRef.current === requestSeq) setTarget(build(inode));
        });
    };

    const open = useEventCallback((file: PresentedFileItem, items: PresentedFileItem[] = [file]) => {
        const uuid = file.uuid?.trim();
        if (!uuid || file.is_dir) return;
        const filename = file.filename || file.path || 'File';
        const siblings = previewablePresentedFiles(items);
        const index = Math.max(0, siblings.indexOf(file));
        openResolved(uuid, (inode) => ({ uuid, filename, inode, siblings, index }));
    });

    // A `video_frames` still opens its video at the moment it was taken.
    const openVideoAt = useEventCallback((uuid: string, seconds: number) => {
        openResolved(uuid, (inode) => ({
            uuid,
            filename: inode?.name || 'Video',
            inode,
            siblings: [],
            index: 0,
            videoStartMs: Math.max(0, Math.round(seconds * 1000)),
        }));
    });

    // A score filed in a folder is a file: the preview opens it, as the
    // explorer does. One kept in the conversation is read from there.
    const openScore = useEventCallback((attachment: ChatAttachment) => {
        if (attachment.fileUuid) {
            open({ uuid: attachment.fileUuid, filename: attachment.name, path: attachment.name });
            return;
        }
        setTarget(null);
        setScore(attachment);
    });

    const move = useEventCallback((delta: number) => {
        if (!target) return;
        const next = target.siblings[target.index + delta];
        if (next) open(next, target.siblings);
    });

    const reset = useEventCallback(() => {
        setTarget(null);
        setScore(null);
    });

    return {
        target,
        /** The score kept in the conversation that is open, if one is. */
        score,
        open,
        openVideoAt,
        openScore,
        move,
        hasPrev: Boolean(target && target.index > 0),
        hasNext: Boolean(target && target.index < target.siblings.length - 1),
        /** Something is laid over the chat: the file, or the score. */
        isOpen: target !== null || score !== null,
        reset,
    };
};
