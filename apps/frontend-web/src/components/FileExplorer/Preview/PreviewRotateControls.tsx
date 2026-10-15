import React from 'react';
import { useTranslation } from 'react-i18next';
import { motion } from 'framer-motion';
import { RotateCcw, RotateCw } from 'lucide-react';
import styles from './PreviewRotateControls.module.css';

interface PreviewRotateControlsProps {
  /** A turn is being saved: the buttons wait, so turns cannot stack up on the server. */
  isRotating: boolean;
  onRotate: (deltaDegrees: number) => void;
}

/** Turn left / turn right, above a photo's information. */
const PreviewRotateControls: React.FC<PreviewRotateControlsProps> = ({ isRotating, onRotate }) => {
  const { t } = useTranslation();
  const button = (delta: -90 | 90) => {
    const label = delta < 0 ? t('preview.rotate.left') : t('preview.rotate.right');
    const Icon = delta < 0 ? RotateCcw : RotateCw;
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onRotate(delta);
        }}
        disabled={isRotating}
        title={label}
        aria-label={label}
        className={`ui-secondary-action ${styles.rotateButton} ${isRotating ? styles.rotateButtonRotating : styles.rotateButtonReady}`}
      >
        {isRotating ? (
          <motion.div animate={{ rotate: delta < 0 ? -360 : 360 }} transition={{ repeat: Infinity, duration: 0.9, ease: 'linear' }}>
            <Icon size={18} />
          </motion.div>
        ) : (
          <Icon size={18} />
        )}
      </button>
    );
  };
  return (
    <div className={styles.rotateControls}>
      {button(-90)}
      {button(90)}
    </div>
  );
};

export default PreviewRotateControls;
