import { useState } from 'react';
import type { Inode } from '../../../types';
import useEventCallback from '../../../hooks/useEventCallback';
import type { LeftOut } from '../../../hooks/useFileOperations';

/**
 * The explorer's dialogs, one at a time, and the only place that says which
 * is open (frontend-structure-followups-2026-10-15.md 段 B2). An upload's
 * name conflict is the upload provider's; it shares the conflict dialog.
 */
export type ExplorerDialog =
    | { kind: 'acl' }
    | { kind: 'rename'; ino: number; name: string }
    | { kind: 'share'; file: Inode }
    | { kind: 'conversion' }
    | { kind: 'upscale' }
    | { kind: 'separation' }
    | { kind: 'utaformatix' }
    | { kind: 'delete'; items: Inode[] }
    | { kind: 'move'; items: Inode[] }
    /** What a move or copy left out, and why. */
    | { kind: 'leftOut'; left: LeftOut }
    /** A new file or folder's name is taken: `overwrite` creates it anyway. */
    | { kind: 'nameConflict'; name: string; overwrite: () => void };

/**
 * Which dialog is open. UtaFormatix stays mounted after its first open, so
 * the conversion picked in it is still picked next time; the others mount
 * when they open.
 */
export const useExplorerDialog = () => {
    const [dialog, setDialog] = useState<ExplorerDialog | null>(null);
    const [utaformatixMounted, setUtaformatixMounted] = useState(false);
    const open = useEventCallback((next: ExplorerDialog) => {
        if (next.kind === 'utaformatix') setUtaformatixMounted(true);
        setDialog(next);
    });
    const close = useEventCallback(() => setDialog(null));
    const rename = useEventCallback((file: Inode) => open({ kind: 'rename', ino: file.id, name: file.name }));
    return { dialog, open, close, rename, utaformatixMounted };
};
