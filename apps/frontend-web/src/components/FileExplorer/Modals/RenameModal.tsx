import React, { useState } from 'react';
import { AlertTriangle, Edit2, Loader2 } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import NestedModalShell from '../../common/NestedModalShell';
import styles from './RenameModal.module.css';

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
    const [name, setName] = useState(initialName);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [errorState, setErrorState] = useState<RenameErrorState | null>(null);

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
                : (t('hooks.renameFailed') as string);
            setErrorState({
                kind: errorCode === 'NAME_CONFLICT' ? 'conflict' : 'generic',
                message,
            });
            setIsSubmitting(false);
        }
    };

    return (
        <NestedModalShell
            isOpen={isOpen}
            onClose={onClose}
            icon={<Edit2 size={20} />}
            title={t('common.rename')}
            width="400px"
            showClose={false}
            busy={isSubmitting}
        >
            <form onSubmit={handleSubmit} className={styles.form}>
            <div className={styles.nameField}>
                <input
                    className={`glass-input ${styles.nameInput}`}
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
                        borderColor: errorState ? 'var(--danger-border)' : undefined,
                        boxShadow: errorState ? '0 0 0 1px var(--danger-soft)' : undefined,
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
                            className={styles.errorAlert}
                        >
                            <div className={styles.errorIcon}>
                                <AlertTriangle size={16} />
                            </div>
                            <div className={styles.errorBody}>
                                <div className={styles.errorTitle}>
                                    {errorState.kind === 'conflict'
                                        ? t('shared.actions.renameConflict.title')
                                        : t('common.error')}
                                </div>
                                <div className={styles.errorMessage}>
                                    {errorState.message}
                                </div>
                                {errorState.kind === 'conflict' && (
                                    <div className={styles.conflictHint}>
                                        {t('shared.actions.renameConflict.hint')}
                                    </div>
                                )}
                            </div>
                        </motion.div>
                    )}
                </AnimatePresence>
            </div>

            <div className={styles.actions}>
                <button
                    type="button"
                    onClick={onClose}
                    disabled={isSubmitting}
                    className={`ui-secondary-action ${styles.cancelButton}`}
                >
                    {t('common.cancel')}
                </button>
                <button
                    type="submit"
                    disabled={!canSubmit}
                    className={`ui-primary-action ${styles.submitButton}`}
                >
                    {isSubmitting ? (
                        <span className={styles.submittingLabel}>
                            <Loader2 size={16} className="animate-spin" />
                            {t('common.processing')}
                        </span>
                    ) : (
                        t('common.save')
                    )}
                </button>
            </div>
        </form>
        </NestedModalShell>
    );
};

export default RenameModal;
