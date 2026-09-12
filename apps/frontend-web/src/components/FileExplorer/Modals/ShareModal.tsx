import React from 'react';
import { Share2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import ShareSection from '../Sidebar/ShareSection';
import NestedModalShell from '../../common/NestedModalShell';
import type { Inode } from '../../../types';

interface ShareModalProps {
    isOpen: boolean;
    onClose: () => void;
    file: Inode | null;
}

const ShareModal: React.FC<ShareModalProps> = ({ isOpen, onClose, file }) => {
    const { t } = useTranslation();

    if (!file) return null;

    return (
        <NestedModalShell
            isOpen={isOpen}
            onClose={onClose}
            icon={<Share2 size={20} />}
            title={t('explorer.shareFile') || 'Share File'}
            scroll="body"
        >
            <div style={{ marginBottom: '8px' }}>
                <p style={{ fontSize: '14px', color: 'var(--text-muted)', marginBottom: '4px' }}>
                    {t('explorer.sharingLinkFor') || 'Sharing link for:'}
                </p>
                <p style={{ fontSize: '15px', fontWeight: 500, color: 'var(--text-primary)', wordBreak: 'break-all' }}>
                    {file.name}
                </p>
            </div>

            <ShareSection file={file} initialShowCreateForm={true} isModal={true} />
        </NestedModalShell>
    );
};

export default ShareModal;
