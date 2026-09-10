import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Edit2, Loader2 } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { useViewportMetrics } from '../../../hooks/useViewportMetrics';

interface RenameModalProps {
    isOpen: boolean;
    onClose: () => void;
    onConfirm: (newName: string) => Promise<void> | void;
    initialName: string;
}

type RenameErrorState = {
    kind: 'conflict' | 'generic';
    message: string;
};

const RenameModal: React.FC<RenameModalProps> = ({ isOpen, onClose, onConfirm, initialName }) => {
    const { t } = useTranslation();
    const viewport = useViewportMetrics();
    const [name, setName] = useState(initialName);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [errorState, setErrorState] = useState<RenameErrorState | null>(null);

    if (!isOpen) return null;

    const overlayPadding = viewport.width < 768 ? 12 : 16;
    const maxContentHeight = viewport.height > 0
        ? `${Math.max(0, viewport.height - (overlayPadding * 2))}px`
        : 'calc(var(--app-viewport-height) - 32px)';

    const trimmedName = name.trim();
    const canSubmit = Boolean(trimmedName) && trimmedName !== initialName && !isSubmitting;

    const handleSubmit = async (e?: React.FormEvent) => {
        e?.preventDefault();
        if (!trimmedName || trimmedName === initialName) {
            onClose();
            return;
        }

        setIsSubmitting(true);
        setErrorState(null);

        try {
            await onConfirm(trimmedName);
            onClose();
        } catch (error) {
            const errorCode = typeof error === 'object' && error !== null
                ? (error as { code?: string }).code
                : undefined;
            const message = error instanceof Error && error.message
                ? error.message
                : (t('hooks.renameFailed', { defaultValue: 'Rename failed' }) as string);
            setErrorState({
                kind: errorCode === 'NAME_CONFLICT' ? 'conflict' : 'generic',
                message,
            });
            setIsSubmitting(false);
        }
    };

    return createPortal(
        <AnimatePresence>
            {isOpen && (
                <div style={{
                    position: 'fixed',
                    top: viewport.offsetTop,
                    left: viewport.offsetLeft,
                    width: viewport.width,
                    height: viewport.height,
                    zIndex: 9999,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: `${overlayPadding}px`,
                    boxSizing: 'border-box',
                    overflow: 'hidden',
                }}>
                    <motion.div
                        className="modal-backdrop"
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        onClick={() => {
                            if (!isSubmitting) onClose();
                        }}
                        style={{
                            position: 'absolute',
                            inset: 0,
                            background: 'rgba(0,0,0,0.6)',
                            backdropFilter: 'blur(4px)',
                        }}
                    />
                    <motion.div
                        className="modal-content glass"
                        initial={{ opacity: 0, scale: 0.95, y: 20 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.95, y: 20 }}
                        onClick={(e) => e.stopPropagation()}
                        style={{
                            position: 'relative',
                            zIndex: 1,
                            width: '400px',
                            maxWidth: '100%',
                            maxHeight: maxContentHeight,
                            overflowY: 'auto',
                            boxSizing: 'border-box',
                            padding: '24px',
                            borderRadius: '16px',
                            border: '1px solid var(--border-color)',
                            background: 'var(--panel-bg)',
                            boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)'
                        }}
                    >
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                                <div style={{
                                    width: '40px',
                                    height: '40px',
                                    borderRadius: '10px',
                                    background: 'var(--accent-soft)',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    color: 'var(--accent-primary)'
                                }}>
                                    <Edit2 size={20} />
                                </div>
                                <h3 style={{ fontSize: '18px', fontWeight: 600, color: 'var(--text-primary)' }}>
                                    {t('common.rename')}
                                </h3>
                            </div>

                            <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                                    <input
                                        className="glass-input"
                                        autoFocus
                                        type="text"
                                        value={name}
                                        onChange={(e) => {
                                            setName(e.target.value);
                                            if (errorState) setErrorState(null);
                                        }}
                                        onKeyDown={(e) => {
                                            if (e.key === 'Escape' && !isSubmitting) onClose();
                                        }}
                                        aria-invalid={Boolean(errorState)}
                                        style={{
                                            width: '100%',
                                            borderRadius: '8px',
                                            padding: '12px 16px',
                                            fontSize: '14px',
                                            borderColor: errorState ? 'var(--danger-border)' : undefined,
                                            boxShadow: errorState ? '0 0 0 1px rgba(248, 113, 113, 0.16)' : undefined,
                                        }}
                                        onFocus={(e) => {
                                            const value = e.currentTarget.value;
                                            const lastDot = value.lastIndexOf('.');
                                            if (lastDot > 0) {
                                                e.currentTarget.setSelectionRange(0, lastDot);
                                            } else {
                                                e.currentTarget.select();
                                            }
                                        }}
                                    />

                                    <AnimatePresence initial={false}>
                                        {errorState && (
                                            <motion.div
                                                key="rename-error"
                                                initial={{ opacity: 0, y: -4 }}
                                                animate={{ opacity: 1, y: 0 }}
                                                exit={{ opacity: 0, y: -4 }}
                                                role="alert"
                                                aria-live="polite"
                                                style={{
                                                    display: 'flex',
                                                    gap: '12px',
                                                    padding: '12px 14px',
                                                    borderRadius: '12px',
                                                    border: '1px solid var(--danger-border)',
                                                    background: 'rgba(127, 29, 29, 0.18)',
                                                    color: 'var(--danger)',
                                                }}
                                            >
                                                <div style={{
                                                    width: '28px',
                                                    height: '28px',
                                                    borderRadius: '999px',
                                                    background: 'var(--danger-soft)',
                                                    display: 'flex',
                                                    alignItems: 'center',
                                                    justifyContent: 'center',
                                                    flexShrink: 0,
                                                    color: 'var(--danger)',
                                                }}>
                                                    <AlertTriangle size={16} />
                                                </div>
                                                <div style={{ minWidth: 0, flex: 1 }}>
                                                    <div style={{ fontSize: '13px', fontWeight: 700, color: 'var(--text-primary)', marginBottom: '4px' }}>
                                                        {errorState.kind === 'conflict'
                                                            ? t('shared.actions.renameConflict.title', { defaultValue: t('common.error') })
                                                            : t('common.error')}
                                                    </div>
                                                    <div style={{ fontSize: '13px', lineHeight: 1.55 }}>
                                                        {errorState.message}
                                                    </div>
                                                    {errorState.kind === 'conflict' && (
                                                        <div style={{ marginTop: '6px', fontSize: '12px', lineHeight: 1.5, color: 'var(--danger)' }}>
                                                            {t('shared.actions.renameConflict.hint', {
                                                                defaultValue: 'Choose a different name and try again.',
                                                            })}
                                                        </div>
                                                    )}
                                                </div>
                                            </motion.div>
                                        )}
                                    </AnimatePresence>
                                </div>

                                <div style={{ display: 'flex', gap: '12px', marginTop: '4px' }}>
                                    <button
                                        type="button"
                                        onClick={onClose}
                                        disabled={isSubmitting}
                                        className="ui-secondary-action"
                                        style={{ flex: 1, padding: '10px' }}
                                    >
                                        {t('common.cancel')}
                                    </button>
                                    <button
                                        type="submit"
                                        disabled={!canSubmit}
                                        className="ui-primary-action"
                                        style={{ flex: 1, padding: '10px' }}
                                    >
                                        {isSubmitting ? (
                                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                                                <Loader2 size={16} className="animate-spin" />
                                                {t('common.processing')}
                                            </span>
                                        ) : (
                                            t('common.save')
                                        )}
                                    </button>
                                </div>
                            </form>
                        </div>
                    </motion.div>
                </div>
            )}
        </AnimatePresence>,
        document.body
    );
};

export default RenameModal;
