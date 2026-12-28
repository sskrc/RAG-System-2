import { useEffect, useState } from 'react';
import type { Inode } from '../../../types';
import useEventCallback from '../../../hooks/useEventCallback';
import { copyTextToClipboard } from '../../../utils/clipboard';
import type { ShortcutScopeHandle } from '../../../shortcuts';
import { collectClipboardUploads } from './directoryHandles';
import { isKeyboardEditableTarget } from './fileNavigator';

interface ExplorerClipboardOptions {
    selection: () => Inode[];
    currentIno: () => number;
    /** Returns the ones that did not go. */
    move: (inos: number[], destination: number) => Promise<number[]>;
    copy: (inos: number[], destination: number) => Promise<unknown>;
    /** The open folder read again after a paste. */
    reload: () => void;
    /** Files pasted from the OS. */
    upload: (files: { file: File; path?: string }[], emptyDirs: string[]) => Promise<unknown>;
    /** The explorer's keyboard scope: a paste is the explorer's only when nothing above it owns the keyboard. */
    scope: ShortcutScopeHandle;
    /** Back to the file list after the OS clipboard took the focus. */
    refocus: () => void;
}

/**
 * Cut, copy and paste of files. Ctrl+C / Ctrl+X keep the selection in the
 * app's clipboard; a paste puts it into the open folder (moved, or copied).
 * Files pasted from the OS are uploaded instead — they win, as the OS
 * clipboard is the newer one, which is why a copy here claims it too.
 */
export const useExplorerClipboard = (options: ExplorerClipboardOptions) => {
    const [clipboard, setClipboard] = useState<{ mode: 'copy' | 'cut'; items: Inode[] } | null>(null);

    const takeSelection = useEventCallback((mode: 'copy' | 'cut') => {
        const items = options.selection();
        if (items.length === 0) return;
        setClipboard({ mode, items: [...items] });
        // Claim the OS clipboard too: paste gives OS files priority, so files
        // copied earlier in the OS explorer would otherwise shadow this in-app
        // cut/copy and turn Ctrl+X into a re-upload of stale files.
        void copyTextToClipboard(items.map((file) => file.name).join('\n')).finally(options.refocus);
    });

    const pasteHere = async () => {
        if (!clipboard || clipboard.items.length === 0) return;
        const inos = clipboard.items.map((item) => item.id);
        const destination = options.currentIno();
        if (clipboard.mode === 'cut') {
            const left = new Set(await options.move(inos, destination));
            const items = clipboard.items.filter((item) => left.has(item.id));
            // What did not go stays cut, for another folder
            // (feature-gaps-2026-12-28.md 18); a newer cut or copy made while
            // the move ran stays as it is.
            setClipboard((current) => (current !== clipboard ? current : items.length > 0 ? { mode: 'cut', items } : null));
        } else {
            await options.copy(inos, destination);
        }
        options.reload();
    };

    /** A paste: OS files are uploaded, else the app's clipboard goes here. False when there was nothing to paste. */
    const paste = useEventCallback((clipboardData: DataTransfer | null): boolean => {
        const uploads = collectClipboardUploads(clipboardData);
        if (uploads) {
            void uploads.then(async ({ uploads: files, emptyDirs }) => {
                // Nothing extractable (a folder pasted in a browser without
                // getAsFileSystemHandle): the app's clipboard, rather than
                // swallowing the paste.
                if (files.length > 0 || emptyDirs.length > 0) await options.upload(files, emptyDirs);
                else await pasteHere();
            });
            return true;
        }
        if (clipboard && clipboard.items.length > 0) {
            void pasteHere();
            return true;
        }
        return false;
    });

    const { scope } = options;
    useEffect(() => {
        const onPaste = (event: ClipboardEvent) => {
            // `paste` is not a key event, so it stays on window -- but it asks
            // the same ownership question the dispatcher answers.
            if (event.defaultPrevented || scope.isBlocked()) return;
            if (isKeyboardEditableTarget(event.target)) return;
            if (paste(event.clipboardData)) event.preventDefault();
        };
        window.addEventListener('paste', onPaste);
        return () => window.removeEventListener('paste', onPaste);
    }, [paste, scope]);

    return { takeSelection };
};
