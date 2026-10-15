import { useCallback, useEffect, useRef, useState } from 'react';
import useEventCallback from '../../hooks/useEventCallback';
import type { Inode } from '../../types';
import type { PresentedFileItem } from './chatTypes';
import { previewablePresentedFiles, resolvePresentedFileInode } from './chatMessages';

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
 * A file the chat mentioned, open in the file preview over the chat.
 *
 * Opening pushes a history entry, so Back closes the preview rather than
 * leaving the chat; paging keeps the overlay (and the entry). Each open
 * resolves the full inode first, so the overlay takes the same path as the
 * explorer's preview (storage mode, size, MIME, preview URLs); a slower
 * answer for an earlier click is dropped.
 */
export const useChatFilePreview = (onNavigate?: (tab: string) => void) => {
    const [target, setTarget] = useState<ChatPreviewTarget | null>(null);
    const requestSeqRef = useRef(0);
    const historyActiveRef = useRef(false);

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

    const move = useEventCallback((delta: number) => {
        if (!target) return;
        const next = target.siblings[target.index + delta];
        if (next) open(next, target.siblings);
    });

    const close = useCallback(() => {
        // The entry pushed on open is consumed; its popstate closes the preview.
        if (historyActiveRef.current) window.history.back();
        else setTarget(null);
    }, []);

    const isOpen = target !== null;
    useEffect(() => {
        if (!isOpen) return undefined;
        window.history.pushState({ ...(window.history.state ?? {}), aiChatPreview: true }, '', window.location.href);
        historyActiveRef.current = true;
        const handlePopState = () => {
            historyActiveRef.current = false;
            setTarget(null);
        };
        window.addEventListener('popstate', handlePopState);
        return () => {
            window.removeEventListener('popstate', handlePopState);
            if (historyActiveRef.current) {
                // Closed without a popstate (cleared, or the chat unmounted):
                // the entry would be a dead Back.
                historyActiveRef.current = false;
                window.history.back();
            }
        };
    }, [isOpen]);

    /** A folder or a file in the explorer: the explorer reads `?dir=` / `?file=` when its tab opens. */
    const openInExplorer = useEventCallback((file: PresentedFileItem) => {
        if (!file.uuid?.trim()) return;
        const url = new URL(window.location.href);
        url.searchParams.set(file.is_dir ? 'dir' : 'file', file.uuid);
        url.searchParams.delete(file.is_dir ? 'file' : 'dir');
        window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
        onNavigate?.('explorer');
    });

    const reset = useEventCallback(() => setTarget(null));

    return {
        target,
        open,
        openVideoAt,
        move,
        hasPrev: Boolean(target && target.index > 0),
        hasNext: Boolean(target && target.index < target.siblings.length - 1),
        close,
        openInExplorer,
        reset,
    };
};
