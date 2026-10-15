import { useState } from 'react';
import type { Inode } from '../../../types';
import useEventCallback from '../../../hooks/useEventCallback';

/** The explorer's own dialogs, one at a time. (Delete, move and conflict belong to the file operations.) */
export type ExplorerDialog =
    | { kind: 'acl' }
    | { kind: 'rename'; ino: number; name: string }
    | { kind: 'share'; file: Inode }
    | { kind: 'conversion' }
    | { kind: 'upscale' }
    | { kind: 'utaformatix' };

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
