import React from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import styles from './PreviewNavButton.module.css';

interface PreviewNavButtonProps {
  direction: 'prev' | 'next';
  /** Null when there is no file that way: the space stays, so the card does not move. */
  onClick: (() => void) | null;
}

/** The arrow beside the card that steps to the previous or next file. */
const PreviewNavButton: React.FC<PreviewNavButtonProps> = ({ direction, onClick }) => {
  const { t } = useTranslation();
  if (!onClick) return <div className={`full-preview-nav-placeholder ${styles.navPlaceholder}`} />;
  const label = direction === 'prev' ? t('preview.previousFile') : t('preview.nextFile');
  return (
    <button
      type="button"
      className="full-preview-nav"
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      aria-label={label}
      title={label}
    >
      {direction === 'prev' ? <ChevronLeft size={32} /> : <ChevronRight size={32} />}
    </button>
  );
};

export default PreviewNavButton;
