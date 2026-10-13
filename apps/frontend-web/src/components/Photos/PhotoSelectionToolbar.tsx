import React from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { X } from 'lucide-react';
import styles from './PhotoSelectionToolbar.module.css';

export interface PhotoSelectionToolbarAction {
  key: string;
  label: string;
  icon: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  tone?: 'default' | 'accent' | 'danger';
}

interface PhotoSelectionToolbarProps {
  open: boolean;
  selectedCount: number;
  alignRight: boolean;
  actions: PhotoSelectionToolbarAction[];
  closeLabel: string;
  onClose: () => void;
}

const actionColor = (tone: PhotoSelectionToolbarAction['tone']) => {
  if (tone === 'danger') return 'var(--danger)';
  if (tone === 'accent') return 'var(--accent-primary)';
  return 'var(--text-primary)';
};

/**
 * FileExplorer の狭幅時アクションバーに合わせた写真選択メニュー。
 * Explorer の右サイドバーが表示される幅では右端へ寄せる。
 */
const PhotoSelectionToolbar: React.FC<PhotoSelectionToolbarProps> = ({
  open,
  selectedCount,
  alignRight,
  actions,
  closeLabel,
  onClose,
}) => (
  <AnimatePresence>
    {open && selectedCount > 0 && (
      <motion.div
        initial={{ y: 100, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        exit={{ y: 100, opacity: 0 }}
        className={styles.toolbarDock}
        style={{
          left: alignRight ? 'auto' : 0,
          right: alignRight ? '24px' : 0,
          margin: alignRight ? 0 : '0 auto',
        }}
      >
        <div
          className={`glass ${styles.toolbar}`}
        >
          <div
            aria-label={`${selectedCount}`}
            className={styles.selectedCount}
          >
            {selectedCount}
          </div>

          {actions.map((action) => (
            <button
              key={action.key}
              type="button"
              onClick={action.onClick}
              disabled={action.disabled}
              title={action.label}
              aria-label={action.label}
              className={styles.actionButton}
              style={{
                color: action.disabled ? 'var(--text-muted)' : actionColor(action.tone),
                cursor: action.disabled ? 'not-allowed' : 'pointer',
                opacity: action.disabled ? 0.5 : 1,
              }}
            >
              {action.icon}
            </button>
          ))}

          <div className={styles.closeGroup}>
            <button
              type="button"
              onClick={onClose}
              title={closeLabel}
              aria-label={closeLabel}
              className={styles.closeButton}
            >
              <X size={14} />
            </button>
          </div>
        </div>
      </motion.div>
    )}
  </AnimatePresence>
);

export default PhotoSelectionToolbar;
