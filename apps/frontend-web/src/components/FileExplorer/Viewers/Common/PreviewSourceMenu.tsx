import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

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

        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                setOpen(false);
            }
        };

        document.addEventListener('mousedown', handleOutsideInteraction);
        document.addEventListener('touchstart', handleOutsideInteraction);
        document.addEventListener('keydown', handleKeyDown);

        return () => {
            document.removeEventListener('mousedown', handleOutsideInteraction);
            document.removeEventListener('touchstart', handleOutsideInteraction);
            document.removeEventListener('keydown', handleKeyDown);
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
            <button
                type="button"
                aria-haspopup="menu"
                aria-expanded={open}
                title={badgeTooltip}
                aria-label={badgeTooltip}
                onClick={(event) => {
                    event.stopPropagation();
                    setOpen((current) => !current);
                }}
                style={{
                    padding: 'var(--space-2) var(--space-4)',
                    borderRadius: 'var(--radius-pill)',
                    background: 'rgba(0, 0, 0, 0.55)',
                    border: '1px solid rgba(255, 255, 255, 0.14)',
                    color: 'rgba(255, 255, 255, 0.92)',
                    fontSize: 'var(--text-2)',
                    fontWeight: 'var(--weight-semibold)',
                    lineHeight: 'var(--leading-none)',
                    letterSpacing: '0.02em',
                    userSelect: 'none',
                    pointerEvents: 'auto',
                    cursor: 'pointer',
                    backdropFilter: 'blur(8px)',
                    WebkitBackdropFilter: 'blur(8px)',
                }}
            >
                {t('preview.media.previewBadge')}
            </button>

            {open && (
                <div
                    role="menu"
                    style={{
                        position: 'absolute',
                        top: 'calc(100% + 8px)',
                        left: 0,
                        minWidth: '176px',
                        padding: 'var(--space-3)',
                        borderRadius: 'var(--radius-2)',
                        border: '1px solid rgba(255, 255, 255, 0.12)',
                        background: 'rgba(16, 16, 24, 0.96)',
                        backdropFilter: 'blur(16px)',
                        WebkitBackdropFilter: 'blur(16px)',
                        boxShadow: '0 16px 40px rgba(0, 0, 0, 0.35)',
                    }}
                >
                    <button
                        className="ui-dark-menu-row"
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
