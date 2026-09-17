import React from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useViewportMetrics } from '../../hooks/useViewportMetrics';
import { BREAKPOINT } from '../../theme/breakpoints';

/**
 * The shared shell for dialogs that open *on top of* another overlay: a portal
 * to body, a visualViewport-measured wrapper (so the card dodges the mobile
 * keyboard instead of being pushed off-screen), the nested backdrop, and the
 * `.modal-content` card with an icon-badge header.
 *
 * This is the `.modal-content--nested` shape only — the padded card. The other
 * dialog shape, `.modal-sheet--nested` (header/body/footer scroll container,
 * see `index.css`), owns its own padding and is deliberately not covered here.
 */
export interface NestedModalShellProps {
    isOpen: boolean;
    onClose: () => void;
    /** Rendered inside the accent badge left of the title. Omit for no badge. */
    icon?: React.ReactNode;
    title: React.ReactNode;
    /** Extra lines under the title (file name / path). */
    subtitle?: React.ReactNode;
    /** CSS width of the card. */
    width?: string;
    /** Gap between the header and the body. */
    gap?: number;
    /**
     * `'content'` scrolls the whole card, header included. `'body'` pins the
     * header and scrolls only the children — use it when the body is a long
     * list the user scrolls while the title stays visible.
     */
    scroll?: 'content' | 'body';
    /** Header close button. Forms that end in an explicit Cancel omit it. */
    showClose?: boolean;
    /** While true, the backdrop click is ignored and close is disabled. */
    busy?: boolean;
    /** Overrides the viewport-derived cap. */
    maxHeight?: string;
    /** Feeds `--backdrop-blur`; the default 4px comes from `.modal-backdrop`. */
    backdropBlur?: string;
    /** Larger badge and title, for the wide report dialogs. */
    emphasis?: 'default' | 'large';
    contentStyle?: React.CSSProperties;
    bodyStyle?: React.CSSProperties;
    children: React.ReactNode;
}

const NestedModalShell: React.FC<NestedModalShellProps> = ({
    isOpen,
    onClose,
    icon,
    title,
    subtitle,
    width = '450px',
    gap = 20,
    scroll = 'content',
    showClose = true,
    busy = false,
    maxHeight,
    backdropBlur,
    emphasis = 'default',
    contentStyle,
    bodyStyle,
    children,
}) => {
    const { t } = useTranslation();
    const viewport = useViewportMetrics();

    if (!isOpen) return null;

    const overlayPadding = viewport.width < BREAKPOINT.COMPACT ? 12 : 16;
    const resolvedMaxHeight = maxHeight ?? (viewport.height > 0
        ? `${Math.max(0, viewport.height - (overlayPadding * 2))}px`
        : 'calc(var(--app-viewport-height) - 32px)');

    const requestClose = () => {
        if (!busy) onClose();
    };

    const badgeSize = emphasis === 'large' ? 44 : 40;

    return createPortal(
        <AnimatePresence>
            {isOpen && (
                <div style={{
                    position: 'fixed',
                    top: viewport.offsetTop,
                    left: viewport.offsetLeft,
                    width: viewport.width,
                    height: viewport.height,
                    zIndex: 'var(--z-overlay-backdrop)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: `${overlayPadding}px`,
                    boxSizing: 'border-box',
                    overflow: 'hidden',
                }}>
                    <motion.div
                        className="modal-backdrop modal-backdrop--nested"
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        onClick={requestClose}
                        style={backdropBlur ? ({ '--backdrop-blur': backdropBlur } as React.CSSProperties) : undefined}
                    />
                    <motion.div
                        role="dialog"
                        aria-modal="true"
                        className="modal-content modal-content--nested"
                        initial={{ opacity: 0, scale: 0.95, y: 20 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.95, y: 20 }}
                        onClick={(e) => e.stopPropagation()}
                        style={{
                            width,
                            maxHeight: resolvedMaxHeight,
                            display: 'flex',
                            flexDirection: 'column',
                            gap: `${gap}px`,
                            overflowY: scroll === 'content' ? 'auto' : 'hidden',
                            overflowX: 'hidden',
                            ...contentStyle,
                        }}
                    >
                        <div style={{
                            display: 'flex',
                            alignItems: subtitle ? 'flex-start' : 'center',
                            justifyContent: 'space-between',
                            gap: 'var(--space-6)',
                            flexShrink: 0,
                        }}>
                            <div style={{
                                display: 'flex',
                                alignItems: subtitle ? 'flex-start' : 'center',
                                gap: 'var(--space-5)',
                                minWidth: 0,
                            }}>
                                {icon && (
                                    <div style={{
                                        width: `${badgeSize}px`,
                                        height: `${badgeSize}px`,
                                        borderRadius: emphasis === 'large' ? 'var(--radius-3)' : 'var(--radius-2)',
                                        background: 'var(--accent-soft)',
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        color: 'var(--accent-primary)',
                                        flexShrink: 0,
                                    }}>
                                        {icon}
                                    </div>
                                )}
                                <div style={{ minWidth: 0 }}>
                                    <h3 style={{
                                        fontSize: 'var(--text-5)',
                                        fontWeight: emphasis === 'large' ? 'var(--weight-bold)' : 'var(--weight-semibold)',
                                        color: 'var(--text-primary)',
                                        margin: 0,
                                    }}>
                                        {title}
                                    </h3>
                                    {subtitle}
                                </div>
                            </div>
                            {showClose && (
                                <button
                                    type="button"
                                    className="ui-icon-button"
                                    onClick={onClose}
                                    disabled={busy}
                                    aria-label={t('common.close', 'Close')}
                                >
                                    <X size={20} />
                                </button>
                            )}
                        </div>

                        <div
                            style={{
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 'var(--space-6)',
                                minHeight: 0,
                                ...(scroll === 'body'
                                    ? { flex: 1, overflowY: 'auto', paddingRight: 'var(--space-1)', WebkitOverflowScrolling: 'touch' }
                                    : null),
                                ...bodyStyle,
                            }}
                        >
                            {children}
                        </div>
                    </motion.div>
                </div>
            )}
        </AnimatePresence>,
        document.body
    );
};

export default NestedModalShell;
