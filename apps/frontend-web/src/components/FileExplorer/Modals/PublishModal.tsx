import React from 'react';
import { Globe } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import NestedModalShell from '../../common/NestedModalShell';
import type { Inode } from '../../../types';
import PublishSection from '../Sidebar/PublishSection';
import styles from './PublishModal.module.css';

interface PublishModalProps {
    isOpen: boolean;
    onClose: () => void;
    file: Inode | null;
}

const PublishModal: React.FC<PublishModalProps> = ({ isOpen, onClose, file }) => {
    const { t } = useTranslation();

    if (!file) return null;

    return (
        <NestedModalShell
            isOpen={isOpen}
            onClose={onClose}
            icon={<Globe size={20} />}
            title={t('publish.title')}
            scroll="body"
        >
            <div className={styles.target}>
                <p className={styles.targetLabel}>
                    {t('publish.target')}
                </p>
                <p className={styles.targetName}>
                    {file.name}
                </p>
            </div>

            <PublishSection file={file} initialShowCreateForm={true} isModal={true} />
        </NestedModalShell>
    );
};

export default PublishModal;
