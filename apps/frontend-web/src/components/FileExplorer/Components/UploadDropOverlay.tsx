import React from 'react';
import { useTranslation } from 'react-i18next';
import { AnimatePresence, motion } from 'framer-motion';
import { UploadCloud } from 'lucide-react';
import styles from './UploadDropOverlay.module.css';

/** Over the explorer while files from the OS are dragged onto it: where they will go. */
const UploadDropOverlay: React.FC<{ visible: boolean; folderName: string }> = ({ visible, folderName }) => {
    const { t } = useTranslation();
    return (
        <AnimatePresence>
            {visible && (
                <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    className={styles.dropOverlay}
                >
                    <div className={styles.dropCard}>
                        <div className={styles.dropIcon}>
                            <UploadCloud size={32} />
                        </div>
                        <span className={styles.dropLabel}>{t('explorer.dropToUploadTo', { name: folderName })}</span>
                    </div>
                </motion.div>
            )}
        </AnimatePresence>
    );
};

export default UploadDropOverlay;
