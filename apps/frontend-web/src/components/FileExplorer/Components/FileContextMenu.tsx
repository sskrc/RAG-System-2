import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { motion } from 'framer-motion';
import { Edit2, Info, Share2, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Inode } from '../../../types';

interface FileContextMenuProps {
    file: Inode;
    x: number;
    y: number;
    allowSharing: boolean;
    showDetails: boolean;
    onRename: (file: Inode) => void;
    onDelete: (file: Inode) => void;
    onShare: (file: Inode) => void;
    onDetails: (file: Inode) => void;
    onClose: () => void;
}

const VIEWPORT_MARGIN = 8;

const FileContextMenu: React.FC<FileContextMenuProps> = ({
    file,
    x,
    y,
    allowSharing,
    showDetails,
    onRename,
    onDelete,
    onShare,
    onDetails,
    onClose,
}) => {
    const { t } = useTranslation();
    const menuRef = useRef<HTMLDivElement>(null);
    const [position, setPosition] = useState({ left: x, top: y });

    useLayoutEffect(() => {
        const menu = menuRef.current;
        if (!menu) return;

        const rect = menu.getBoundingClientRect();
        setPosition({
            left: Math.max(VIEWPORT_MARGIN, Math.min(x, window.innerWidth - rect.width - VIEWPORT_MARGIN)),
            top: Math.max(VIEWPORT_MARGIN, Math.min(y, window.innerHeight - rect.height - VIEWPORT_MARGIN)),
        });
        menu.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus({ preventScroll: true });
    }, [allowSharing, showDetails, x, y]);

    useEffect(() => {
        const handlePointerDown = (event: PointerEvent) => {
            if (!menuRef.current?.contains(event.target as Node)) {
                onClose();
            }
        };
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                onClose();
            }
        };
        const handleViewportChange = () => onClose();

        document.addEventListener('pointerdown', handlePointerDown, true);
        document.addEventListener('keydown', handleKeyDown);
        window.addEventListener('resize', handleViewportChange);
        window.addEventListener('scroll', handleViewportChange, true);
        window.addEventListener('blur', handleViewportChange);

        return () => {
            document.removeEventListener('pointerdown', handlePointerDown, true);
            document.removeEventListener('keydown', handleKeyDown);
            window.removeEventListener('resize', handleViewportChange);
            window.removeEventListener('scroll', handleViewportChange, true);
            window.removeEventListener('blur', handleViewportChange);
        };
    }, [onClose]);

    const runAction = (action: (target: Inode) => void) => {
        onClose();
        action(file);
    };

    const handleMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;

        const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);
        if (items.length === 0) return;

        event.preventDefault();
        const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
        if (event.key === 'Home') {
            items[0].focus();
            return;
        }
        if (event.key === 'End') {
            items[items.length - 1].focus();
            return;
        }

        const delta = event.key === 'ArrowDown' ? 1 : -1;
        const nextIndex = currentIndex === -1
            ? 0
            : (currentIndex + delta + items.length) % items.length;
        items[nextIndex].focus();
    };

    return createPortal(
        <motion.div
            ref={menuRef}
            role="menu"
            aria-label={t('explorer.contextMenuLabel', { name: file.name })}
            initial={{ opacity: 0, scale: 0.96, y: -4 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            transition={{ duration: 0.12, ease: 'easeOut' }}
            onContextMenu={(event) => event.preventDefault()}
            onKeyDown={handleMenuKeyDown}
            style={{
                position: 'fixed',
                left: position.left,
                top: position.top,
                zIndex: 1400,
                minWidth: '190px',
                padding: 'var(--space-3)',
                borderRadius: 'var(--radius-3)',
                border: '1px solid var(--border-color)',
                background: 'rgba(22, 22, 34, 0.96)',
                backdropFilter: 'blur(18px)',
                boxShadow: '0 18px 45px rgba(0, 0, 0, 0.48)',
            }}
        >
            <button
                type="button"
                role="menuitem"
                className="file-context-menu-item"
                onClick={() => runAction(onRename)}
            >
                <Edit2 size={16} />
                {t('explorer.contextMenuRename')}
            </button>
            <button
                type="button"
                role="menuitem"
                className="file-context-menu-item file-context-menu-item-danger"
                onClick={() => runAction(onDelete)}
            >
                <Trash2 size={16} />
                {t('common.delete')}
            </button>
            {allowSharing && (
                <button
                    type="button"
                    role="menuitem"
                    className="file-context-menu-item"
                    onClick={() => runAction(onShare)}
                >
                    <Share2 size={16} />
                    {t('common.share')}
                </button>
            )}
            {showDetails && (
                <button
                    type="button"
                    role="menuitem"
                    className="file-context-menu-item file-context-menu-item-separated"
                    onClick={() => runAction(onDetails)}
                >
                    <Info size={16} />
                    {t('common.details')}
                </button>
            )}
        </motion.div>,
        document.body,
    );
};

export default FileContextMenu;
