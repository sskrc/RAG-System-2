import React from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { X } from 'lucide-react';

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
        style={{
          position: 'fixed',
          bottom: 'calc(24px + env(safe-area-inset-bottom, 0px))',
          left: alignRight ? 'auto' : 0,
          right: alignRight ? '24px' : 0,
          margin: alignRight ? 0 : '0 auto',
          maxWidth: 'calc(100vw - 24px)',
          width: 'fit-content',
          zIndex: 'var(--z-floating-toolbar)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <div
          className="glass"
          style={{
            width: '100%',
            background: 'var(--panel-strong)',
            backdropFilter: 'blur(20px)',
            border: '1px solid var(--border-strong)',
            borderRadius: 'var(--radius-5)',
            padding: 'var(--space-4) var(--space-6)',
            display: 'flex',
            alignItems: 'center',
            gap: 'var(--space-6)',
            boxShadow: 'var(--shadow-lg)',
          }}
        >
          <div
            aria-label={`${selectedCount}`}
            style={{
              paddingRight: 'var(--space-5)',
              borderRight: '1px solid var(--border-color)',
              fontSize: 'var(--text-2)',
              fontWeight: 'var(--weight-bold)',
              color: 'var(--accent-primary)',
              display: 'flex',
              alignItems: 'center',
              height: '24px',
            }}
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
              style={{
                background: 'transparent',
                border: 'none',
                color: action.disabled ? 'var(--text-muted)' : actionColor(action.tone),
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: 'var(--space-3)',
                cursor: action.disabled ? 'not-allowed' : 'pointer',
                opacity: action.disabled ? 0.5 : 1,
              }}
            >
              {action.icon}
            </button>
          ))}

          <div style={{ marginLeft: 'var(--space-2)', paddingLeft: 'var(--space-5)', borderLeft: '1px solid var(--border-color)', height: '24px', display: 'flex', alignItems: 'center' }}>
            <button
              type="button"
              onClick={onClose}
              title={closeLabel}
              aria-label={closeLabel}
              style={{
                background: 'var(--surface-hover)',
                border: 'none',
                color: 'var(--text-muted)',
                padding: 'var(--space-3)',
                borderRadius: '50%',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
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
