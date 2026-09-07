import React from 'react';
import { useShortcutScope, useShortcuts } from './context';

interface ShortcutModalScopeProps {
    /** Wires `Escape` to close. Omit when the dialog handles Escape itself. */
    onClose?: () => void;
    /** Lets a permanently mounted dialog declare when it is actually open. */
    enabled?: boolean;
}

/**
 * Drop this inside a modal's portal to hand it the keyboard: while it is
 * mounted, nothing beneath it -- preview overlay, file explorer, app scope --
 * sees a keystroke.
 *
 * It replaces the `data-editor-modal` / `data-photo-face-action-overlay`
 * markers that other listeners used to look for by hand.
 */
const ShortcutModalScope: React.FC<ShortcutModalScopeProps> = ({ onClose, enabled = true }) => {
    const scope = useShortcutScope('modal', { enabled, exclusive: true });

    useShortcuts(scope, {
        'modal.close': onClose ? () => { onClose(); } : undefined,
    });

    return null;
};

export default ShortcutModalScope;
