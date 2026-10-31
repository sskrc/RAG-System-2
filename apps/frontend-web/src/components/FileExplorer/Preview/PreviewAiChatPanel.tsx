import React from 'react';
import { useTranslation } from 'react-i18next';
import { AnimatePresence, motion } from 'framer-motion';
import { X } from 'lucide-react';
import styles from './PreviewAiChatPanel.module.css';

// Lazy: RAG-System's chat host imports the preview (to open the files the chat mentions).
const RagSystemChat = React.lazy(() => import('../../RagSystemChat/RagSystemChat'));

interface PreviewAiChatPanelProps {
  open: boolean;
  /** The file the chat is about. */
  fileUuid?: string;
  onClose: () => void;
}

/** The chat beside the preview (Ctrl+L), asked about the open file. It stays open while stepping through files. */
const PreviewAiChatPanel: React.FC<PreviewAiChatPanelProps> = ({ open, fileUuid, onClose }) => {
  const { t } = useTranslation();
  return (
    <AnimatePresence>
      {open && (
        <motion.aside
          initial={{ opacity: 0, x: 28, scale: 0.985 }}
          animate={{ opacity: 1, x: 0, scale: 1 }}
          exit={{ opacity: 0, x: 28, scale: 0.985 }}
          transition={{ type: 'spring', stiffness: 280, damping: 28 }}
          onClick={(e) => e.stopPropagation()}
          className={styles.aiChatPanel}
        >
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onClose();
            }}
            aria-label={t('common.close') || 'Close'}
            className={`ui-icon-button ui-icon-button--round ${styles.aiChatCloseButton}`}
          >
            <X size={16} />
          </button>
          <div className={styles.aiChatBody}>
            <React.Suspense fallback={<div className="status-pane status-pane--filled">{t('preview.loadingPreview')}</div>}>
              <RagSystemChat selectedFileUuid={fileUuid} autoFocus embedded />
            </React.Suspense>
          </div>
        </motion.aside>
      )}
    </AnimatePresence>
  );
};

export default PreviewAiChatPanel;
