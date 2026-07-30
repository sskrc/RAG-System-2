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
    const menuRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!visible) {
            setOpen(false);
        }
    }, [visible]);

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
                    padding: '4px 8px',
                    borderRadius: '999px',
                    background: 'rgba(0, 0, 0, 0.55)',
                    border: '1px solid rgba(255, 255, 255, 0.14)',
                    color: 'rgba(255, 255, 255, 0.92)',
                    fontSize: '11px',
                    fontWeight: 600,
                    lineHeight: 1,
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
                        padding: '6px',
                        borderRadius: '10px',
                        border: '1px solid rgba(255, 255, 255, 0.12)',
                        background: 'rgba(16, 16, 24, 0.96)',
                        backdropFilter: 'blur(16px)',
                        WebkitBackdropFilter: 'blur(16px)',
                        boxShadow: '0 16px 40px rgba(0, 0, 0, 0.35)',
                    }}
                >
                    <button
                        type="button"
                        role="menuitem"
                        onClick={(event) => {
                            event.stopPropagation();
                            setOpen(false);
                            onLoadOriginal();
                        }}
                        style={{
                            width: '100%',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '10px',
                            padding: '10px 12px',
                            border: 'none',
                            borderRadius: '8px',
                            background: 'transparent',
                            color: 'var(--text-primary)',
                            cursor: 'pointer',
                            fontSize: '13px',
                            fontWeight: 600,
                            textAlign: 'left',
                        }}
                        onMouseEnter={(event) => {
                            event.currentTarget.style.background = 'rgba(255, 255, 255, 0.08)';
                        }}
                        onMouseLeave={(event) => {
                            event.currentTarget.style.background = 'transparent';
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
