import React from 'react';
import { Globe } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import NestedModalShell from '../../common/NestedModalShell';
import type { Inode } from '../../../types';
import PublishSection from '../Sidebar/PublishSection';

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
            <div style={{ marginBottom: '8px' }}>
                <p style={{ fontSize: '14px', color: 'var(--text-muted)', marginBottom: '4px' }}>
                    {t('publish.target')}
                </p>
                <p style={{ fontSize: '16px', fontWeight: 500, color: 'var(--text-primary)', wordBreak: 'break-all' }}>
                    {file.name}
                </p>
            </div>

            <PublishSection file={file} initialShowCreateForm={true} isModal={true} />
        </NestedModalShell>
    );
};

export default PublishModal;
