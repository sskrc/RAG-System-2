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
  if (tone === 'danger') return '#ef4444';
  if (tone === 'accent') return 'var(--accent-primary)';
  return 'white';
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
            background: 'rgba(30, 30, 46, 0.9)',
            backdropFilter: 'blur(20px)',
            border: '1px solid var(--border-strong)',
            borderRadius: '24px',
            padding: '10px 16px',
            display: 'flex',
            alignItems: 'center',
            gap: '16px',
            boxShadow: '0 20px 40px rgba(0, 0, 0, 0.5)',
          }}
        >
          <div
            aria-label={`${selectedCount}`}
            style={{
              paddingRight: '12px',
              borderRight: '1px solid var(--border-color)',
              fontSize: '12px',
              fontWeight: 700,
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
                padding: '6px',
                cursor: action.disabled ? 'not-allowed' : 'pointer',
                opacity: action.disabled ? 0.5 : 1,
              }}
            >
              {action.icon}
            </button>
          ))}

          <div style={{ marginLeft: '4px', paddingLeft: '12px', borderLeft: '1px solid var(--border-color)', height: '24px', display: 'flex', alignItems: 'center' }}>
            <button
              type="button"
              onClick={onClose}
              title={closeLabel}
              aria-label={closeLabel}
              style={{
                background: 'var(--surface-hover)',
                border: 'none',
                color: 'var(--text-muted)',
                padding: '6px',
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
