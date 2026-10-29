import { useCallback, useEffect, useRef, useState } from 'react';
import useEventCallback from '../../hooks/useEventCallback';
import type { Inode } from '../../types';
import type { ChatAttachment, PresentedFileItem } from './chatTypes';
import { goBack, historyMark, markId, navigate, onHistoryPop, pushEntry } from '../../router';
import { explorerLink } from '../FileExplorer/utils/explorerUrl';
import { previewablePresentedFiles, resolvePresentedFileInode } from './chatMessages';

/** The preview's entry: Back from it closes the preview. */
const previewMark = historyMark<string>('__ragChatPreview', (raw) => (typeof raw === 'string' ? raw : null));
/** Whether the entry the preview pushed (`id`) is still the one on top. */
const isOnEntry = (id: string | null) => id !== null && previewMark.read() === id;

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
 * Opening pushes a history entry, so Back closes the preview rather than
 * leaving the chat; paging keeps the overlay (and the entry). Each open
 * resolves the full inode first, so the overlay takes the same path as the
 * explorer's preview (storage mode, size, MIME, preview URLs); a slower
 * answer for an earlier click is dropped.
 */
export const useChatFilePreview = () => {
    const [target, setTarget] = useState<ChatPreviewTarget | null>(null);
    const [score, setScore] = useState<ChatAttachment | null>(null);
    const requestSeqRef = useRef(0);
    const entryIdRef = useRef<string | null>(null);

    const openResolved = (uuid: string, build: (inode: Inode | undefined) => ChatPreviewTarget) => {
        const requestSeq = ++requestSeqRef.current;
        void resolvePresentedFileInode(uuid).then((inode) => {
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

    const close = useCallback(() => {
        // The entry pushed on open is consumed; its Back closes the preview.
        if (isOnEntry(entryIdRef.current)) goBack();
        else {
            setTarget(null);
            setScore(null);
        }
    }, []);

    const isOpen = target !== null || score !== null;
    useEffect(() => {
        if (!isOpen) return undefined;
        const id = markId('chat-preview');
        pushEntry(null, previewMark.set(id));
        entryIdRef.current = id;
        const stop = onHistoryPop(() => {
            if (isOnEntry(id)) return;
            setTarget(null);
            setScore(null);
        });
        return () => {
            stop();
            // Closed without a Back (cleared, or the chat unmounted) while the
            // entry is still on top: it would be a dead Back. Gone to another
            // page, the entry is under it and stays.
            if (isOnEntry(id)) goBack();
            entryIdRef.current = null;
        };
    }, [isOpen]);

    /** A folder or a file in the explorer, from the explorer's own link. */
    const openInExplorer = useEventCallback((file: PresentedFileItem) => {
        const uuid = file.uuid?.trim();
        if (!uuid) return;
        navigate(explorerLink(file.is_dir ? { dir: uuid } : { file: uuid }));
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
        close,
        openInExplorer,
        reset,
    };
};
