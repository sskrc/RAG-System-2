import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { motion } from 'framer-motion';
import styles from './ContextMenu.module.css';
import { ShortcutModalScope } from '../../shortcuts';

/** One row of a right-click menu. */
export interface ContextMenuItem {
    key: string;
    label: string;
    icon: React.ReactNode;
    onSelect: () => void;
    /** A row that deletes or takes away: drawn in the danger tone. */
    danger?: boolean;
    /** A line above the row: the start of another group. */
    separated?: boolean;
    disabled?: boolean;
}

interface ContextMenuProps {
    /** Where the pointer was (client coordinates); the menu is moved in to stay on screen. */
    x: number;
    y: number;
    /** What the menu is about, for a screen reader. */
    label: string;
    items: ContextMenuItem[];
    onClose: () => void;
}

const VIEWPORT_MARGIN = 8;

/**
 * The app's right-click menu: the explorer's (FileContextMenu) and the photos' (photo-context-menu-2026-12-15.md)
 * draw the same one. It opens at the pointer, kept on screen; a click outside, a scroll, a resize, leaving the window
 * or Escape closes it; the arrow keys, Home and End move between its rows. A row closes it before it runs.
 */
const ContextMenu: React.FC<ContextMenuProps> = ({ x, y, label, items, onClose }) => {
    const menuRef = useRef<HTMLDivElement>(null);
    const [position, setPosition] = useState({ left: x, top: y });
    const rowKeys = items.map((item) => item.key).join(' ');

    useLayoutEffect(() => {
        const menu = menuRef.current;
        if (!menu) return;

        const rect = menu.getBoundingClientRect();
        setPosition({
            left: Math.max(VIEWPORT_MARGIN, Math.min(x, window.innerWidth - rect.width - VIEWPORT_MARGIN)),
            top: Math.max(VIEWPORT_MARGIN, Math.min(y, window.innerHeight - rect.height - VIEWPORT_MARGIN)),
        });
        menu.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus({ preventScroll: true });
    }, [rowKeys, x, y]);

    useEffect(() => {
        const handlePointerDown = (event: PointerEvent) => {
            if (!menuRef.current?.contains(event.target as Node)) {
                onClose();
            }
        };
        const handleViewportChange = () => onClose();

        document.addEventListener('pointerdown', handlePointerDown, true);
        window.addEventListener('resize', handleViewportChange);
        window.addEventListener('scroll', handleViewportChange, true);
        window.addEventListener('blur', handleViewportChange);

        return () => {
            document.removeEventListener('pointerdown', handlePointerDown, true);
            window.removeEventListener('resize', handleViewportChange);
            window.removeEventListener('scroll', handleViewportChange, true);
            window.removeEventListener('blur', handleViewportChange);
        };
    }, [onClose]);

    const handleMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;

        const rows = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? []);
        if (rows.length === 0) return;

        event.preventDefault();
        const currentIndex = rows.indexOf(document.activeElement as HTMLButtonElement);
        if (event.key === 'Home') {
            rows[0].focus();
            return;
        }
        if (event.key === 'End') {
            rows[rows.length - 1].focus();
            return;
        }

        const delta = event.key === 'ArrowDown' ? 1 : -1;
        const nextIndex = currentIndex === -1
            ? 0
            : (currentIndex + delta + rows.length) % rows.length;
        rows[nextIndex].focus();
    };

    return createPortal(
        <motion.div
            ref={menuRef}
            role="menu"
            aria-label={label}
            initial={{ opacity: 0, scale: 0.96, y: -4 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            transition={{ duration: 0.12, ease: 'easeOut' }}
            onContextMenu={(event) => event.preventDefault()}
            onKeyDown={handleMenuKeyDown}
            className={`ui-popup ${styles.menu}`}
            style={{
                left: position.left,
                top: position.top,
            }}
        >
            <ShortcutModalScope onClose={onClose} />
            {items.map((item) => (
                <button
                    key={item.key}
                    type="button"
                    role="menuitem"
                    disabled={item.disabled}
                    className={`file-context-menu-item${item.danger ? ' file-context-menu-item-danger' : ''}${item.separated ? ' file-context-menu-item-separated' : ''}`}
                    onClick={() => {
                        onClose();
                        item.onSelect();
                    }}
                >
                    {item.icon}
                    {item.label}
                </button>
            ))}
        </motion.div>,
        document.body,
    );
};

export default ContextMenu;
