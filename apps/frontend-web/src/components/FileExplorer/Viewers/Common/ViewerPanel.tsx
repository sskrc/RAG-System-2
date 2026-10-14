import React from 'react';
import { useTranslation } from 'react-i18next';
import { ShortcutModalScope } from '../../../../shortcuts';
import { useModalLayer } from '../../../../hooks/useModalLayer';

interface ViewerPanelProps {
    /** On a narrow container: a drawer over the content, behind a scrim. */
    drawer: boolean;
    onClose: () => void;
    /** Docked beside a wide container: the wider column (`.vw-panel--wide`). */
    wide?: boolean;
    /** Classes the viewer adds in both forms (`vw-scroll`, `vw-panel--stack`). */
    className?: string;
    children: React.ReactNode;
}

/**
 * A viewer's side panel. Docked beside the content it is part of the page.
 * As a drawer it lies over the content behind a scrim: the content under the
 * scrim goes inert, focus moves into the drawer and comes back to where it
 * was, and Escape closes it (keyboard-unreachable-controls-2026-10-14.md).
 * The viewer's toolbar and the preview's header stay in use above the scrim —
 * the toggle that opened the drawer closes it — so the drawer is a dialog
 * over its part of the viewer, not `aria-modal`. Eleven viewers used to write
 * the scrim and the aside each for themselves, with none of that.
 */
const ViewerPanel: React.FC<ViewerPanelProps> = ({ drawer, onClose, wide = false, className, children }) => {
    const { t } = useTranslation();
    const layerRef = useModalLayer('parent');
    const extra = className ? ` ${className}` : '';

    if (!drawer) {
        return (
            <aside aria-label={t('preview.sidePanel')} className={`vw-panel${wide ? ' vw-panel--wide' : ''}${extra}`}>
                {children}
            </aside>
        );
    }

    return (
        <>
            <ShortcutModalScope onClose={onClose} />
            <div className="vw-scrim" data-modal-backdrop onClick={onClose} />
            <aside
                ref={layerRef}
                role="dialog"
                aria-label={t('preview.sidePanel')}
                className={`vw-panel vw-panel--drawer${extra}`}
            >
                {children}
            </aside>
        </>
    );
};

export default ViewerPanel;
