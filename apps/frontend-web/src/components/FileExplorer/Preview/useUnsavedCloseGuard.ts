import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import useEventCallback from '../../../hooks/useEventCallback';

interface UseUnsavedCloseGuardOptions {
  /** Leaving now would lose an edit. */
  shouldWarn: boolean;
  /** Saves; resolves whether it did. */
  save: () => Promise<boolean>;
  /** Whether there is a way to save at all: without one the dialog offers no "save and close". */
  canSave: boolean;
  /** Drops the unsaved state, so whatever owns it does not ask again. */
  discard: () => void;
  onClose: () => void;
  /** The preview is the page itself (a shared file's page): it does not close. */
  persistent: boolean;
}

/**
 * Leaving a preview with an unsaved edit: the close button, Escape and a
 * click outside ask first (save and close, discard, or stay); stepping to
 * another file asks to discard; leaving the page asks the browser's question.
 *
 * "Save and close" closes only once the save went through (PA-40). A failed
 * save used to close the preview anyway and throw the edit away.
 */
export const useUnsavedCloseGuard = ({ shouldWarn, save, canSave, discard, onClose, persistent }: UseUnsavedCloseGuardOptions) => {
  const { t } = useTranslation();
  const [modalOpen, setModalOpen] = useState(false);
  const [closeSave, setCloseSave] = useState<'idle' | 'saving' | 'failed'>('idle');

  useEffect(() => {
    if (!shouldWarn) return undefined;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [shouldWarn]);

  const requestClose = useEventCallback(() => {
    if (persistent) return;
    if (shouldWarn) {
      setCloseSave('idle');
      setModalOpen(true);
      return;
    }
    discard();
    onClose();
  });

  /** Before stepping to another file: true to go on. */
  const confirmLeave = useEventCallback(() => !shouldWarn || window.confirm(t('preview.discardChangesConfirm')));

  const dismissModal = useEventCallback(() => {
    setCloseSave('idle');
    setModalOpen(false);
  });

  /** Escape with the dialog open: closes the dialog, but not while a save decides whether to close. */
  const escapeModal = useEventCallback(() => {
    if (closeSave !== 'saving') setModalOpen(false);
  });

  const discardAndClose = useEventCallback(() => {
    discard();
    setModalOpen(false);
    onClose();
  });

  const saveAndClose = useEventCallback(async () => {
    if (closeSave === 'saving' || !canSave) return;
    setCloseSave('saving');
    const saved = await save().catch(() => false);
    if (!saved) {
      setCloseSave('failed');
      return;
    }
    setCloseSave('idle');
    setModalOpen(false);
    onClose();
  });

  return {
    modalOpen,
    requestClose,
    confirmLeave,
    escapeModal,
    modalProps: {
      isOpen: modalOpen,
      onClose: dismissModal,
      onDiscard: discardAndClose,
      onSaveAndClose: canSave ? saveAndClose : null,
      saving: closeSave === 'saving',
      saveFailed: closeSave === 'failed',
    },
  };
};
