import React, { useId, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { ChatPortal } from '../chatLayer';
import { useChatModalLayer } from './modalLayer';
import { controls } from '../chatControls';
import styles from './ConfirmDialog.module.css';

/**
 * The stop-and-ask dialog: a round badge, a question, and two buttons. It asks
 * before something is thrown away (a conversation), so its confirm button is
 * the danger one.
 *
 * It is drawn on the chat's layer (`ChatPortal`) and owns the keyboard while it
 * is open (`useChatModalLayer`): Escape closes it, no key goes on to the page, and
 * what is behind it is inert. That is all it asks of anyone: no `container`, no
 * keyboard scope of the app's.
 */
export interface ConfirmDialogProps {
    isOpen: boolean;
    onClose: () => void;
    /**
     * Return the Promise when the action is asynchronous: both buttons stay
     * disabled until it settles, so a second click cannot send the request
     * again.
     */
    onConfirm: () => void | Promise<unknown>;
    /** Drawn inside the round badge above the title. */
    icon: React.ReactNode;
    title: React.ReactNode;
    /** The body. A fragment, so a caller can add its own second line. */
    message: React.ReactNode;
    confirmLabel: React.ReactNode;
    cancelLabel: React.ReactNode;
    /** CSS width of the card. */
    width?: string;
}

const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
    isOpen,
    onClose,
    onConfirm,
    icon,
    title,
    message,
    confirmLabel,
    cancelLabel,
    width = '400px',
}) => {
    const titleId = useId();
    const messageId = useId();
    const [busy, setBusy] = useState(false);
    const { layerRef, onKeyDown } = useChatModalLayer<HTMLDivElement>(() => { if (!busy) onClose(); });
    // Each opening starts idle, even if the previous confirm is still settling.
    const [wasOpen, setWasOpen] = useState(isOpen);
    if (wasOpen !== isOpen) {
        setWasOpen(isOpen);
        if (isOpen) setBusy(false);
    }

    if (!isOpen) return null;

    const handleConfirm = () => {
        if (busy) return;
        const result = onConfirm();
        if (!(result instanceof Promise)) return;
        setBusy(true);
        void result.catch(() => undefined).finally(() => setBusy(false));
    };

    return (
        <ChatPortal>
            <AnimatePresence>
                {isOpen && (
                    <>
                        <motion.div
                            data-chat-backdrop=""
                            className={`${controls.modalBackdrop} ${controls.modalBackdropCenter}`}
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            onClick={busy ? undefined : onClose}
                        />
                        <motion.div
                            ref={layerRef}
                            onKeyDown={onKeyDown}
                            role="alertdialog"
                            aria-modal="true"
                            aria-labelledby={titleId}
                            aria-describedby={messageId}
                            className={`${controls.modalContent} ${styles.fixed}`}
                            initial={{ opacity: 0, scale: 0.95, x: '-50%', y: '-40%' }}
                            animate={{ opacity: 1, scale: 1, x: '-50%', y: '-50%' }}
                            exit={{ opacity: 0, scale: 0.95, x: '-50%', y: '-40%' }}
                            style={{ width }}
                        >
                            <div className={styles.body}>
                                <div className={styles.badge}>{icon}</div>

                                <div>
                                    <h3 id={titleId} className={styles.title}>
                                        {title}
                                    </h3>
                                    <p id={messageId} className={styles.message}>
                                        {message}
                                    </p>
                                </div>

                                <div className={styles.actions}>
                                    <button
                                        type="button"
                                        onClick={onClose}
                                        disabled={busy}
                                        className={`${controls.secondaryAction} ${styles.cancelButton}`}
                                    >
                                        {cancelLabel}
                                    </button>
                                    <button
                                        type="button"
                                        onClick={handleConfirm}
                                        disabled={busy}
                                        aria-busy={busy}
                                        className={`${controls.dangerSolid} ${styles.confirmButton}`}
                                    >
                                        {confirmLabel}
                                    </button>
                                </div>
                            </div>
                        </motion.div>
                    </>
                )}
            </AnimatePresence>
        </ChatPortal>
    );
};

export default ConfirmDialog;
