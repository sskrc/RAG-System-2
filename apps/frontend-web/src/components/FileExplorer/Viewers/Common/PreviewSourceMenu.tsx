import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ShortcutModalScope } from '../../../../shortcuts';

interface PreviewSourceMenuProps {
    visible: boolean;
    onLoadOriginal: () => void;
    loadHighQuality?: boolean;
}

const PreviewSourceMenu: React.FC<PreviewSourceMenuProps> = ({
    visible,
    onLoadOriginal,
    loadHighQuality = false,
}) => {
    const { t } = useTranslation();
    const [open, setOpen] = useState(false);
    const [prevVisible, setPrevVisible] = useState(visible);
    const menuRef = useRef<HTMLDivElement>(null);

    // Close the menu when the badge is hidden so it does not reappear open
    // once `visible` flips back (render-time reset, no extra effect commit).
    if (prevVisible !== visible) {
        setPrevVisible(visible);
        if (!visible) {
            setOpen(false);
        }
    }

    useEffect(() => {
        if (!open) return;

        const handleOutsideInteraction = (event: MouseEvent | TouchEvent) => {
            const target = event.target instanceof Node ? event.target : null;
            if (target && menuRef.current && !menuRef.current.contains(target)) {
                setOpen(false);
            }
        };

        // Escape goes through the ShortcutModalScope rendered with the menu: a
        // document listener ran after preview.close, which closed the whole
        // preview instead of the menu (PA-262).
        document.addEventListener('mousedown', handleOutsideInteraction);
        document.addEventListener('touchstart', handleOutsideInteraction);

        return () => {
            document.removeEventListener('mousedown', handleOutsideInteraction);
            document.removeEventListener('touchstart', handleOutsideInteraction);
        };
    }, [open]);

    if (!visible) return null;

    const badgeTooltip = t('preview.media.previewBadgeTooltip');

    return (
        <div
            ref={menuRef}
            style={{
                position: 'absolute',
                top: '12px',
                left: '12px',
                zIndex: 5,
            }}
        >
            {/* The badge and its menu float on the photo itself, so both draw
                from the `--on-media-*` family through `.vw-plate`: the pixels
                behind them are the user's file and do not lighten because the
                app theme did. Only the pill shape is left inline -- the plate
                is square-cornered by default and this one reads as a chip. */}
            <button
                type="button"
                className="vw-plate"
                aria-haspopup="menu"
                aria-expanded={open}
                title={badgeTooltip}
                aria-label={badgeTooltip}
                onClick={(event) => {
                    event.stopPropagation();
                    setOpen((current) => !current);
                }}
                style={{
                    borderRadius: 'var(--radius-pill)',
                    fontWeight: 'var(--weight-semibold)',
                    lineHeight: 'var(--leading-none)',
                    letterSpacing: '0.02em',
                    userSelect: 'none',
                    pointerEvents: 'auto',
                    cursor: 'pointer',
                }}
            >
                {t('preview.media.previewBadge')}
            </button>

            {open && <ShortcutModalScope onClose={() => setOpen(false)} />}
            {open && (
                <div
                    role="menu"
                    className="vw-plate vw-plate--menu"
                    style={{
                        position: 'absolute',
                        top: 'calc(100% + 8px)',
                        left: 0,
                        minWidth: '176px',
                        padding: 'var(--space-3)',
                    }}
                >
                    <button
                        className="vw-media-menu-row"
                        type="button"
                        role="menuitem"
                        onClick={(event) => {
                            event.stopPropagation();
                            setOpen(false);
                            onLoadOriginal();
                        }}
                    >
                        <span>
                            {loadHighQuality
                                ? t('preview.media.loadHighQuality')
                                : t('preview.media.loadOriginal')}
                        </span>
                    </button>
                </div>
            )}
        </div>
    );
};

export default PreviewSourceMenu;
