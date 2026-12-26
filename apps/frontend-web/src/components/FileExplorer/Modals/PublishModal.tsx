import React from 'react';
import { Globe } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import NestedModalShell from '../../common/NestedModalShell';
import type { Inode } from '../../../types';
import PublishSection from '../Sidebar/PublishSection';
import ModalTarget from './ModalTarget';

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
            <ModalTarget label={t('publish.target')} name={file.name} />

            <PublishSection file={file} initialShowCreateForm={true} isModal={true} />
        </NestedModalShell>
    );
};

export default PublishModal;
