import React from 'react';
import { Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import ConfirmDialog from '@rag-system/ui-kit/components/ConfirmDialog';

interface ShareDeleteConfirmModalProps {
    isOpen: boolean;
    onClose: () => void;
    onConfirm: () => void | Promise<unknown>;
    token: string;
}

const ShareDeleteConfirmModal: React.FC<ShareDeleteConfirmModalProps> = ({ isOpen, onClose, onConfirm, token }) => {
    const { t } = useTranslation();
    const shortToken = token.substring(0, 10).toUpperCase();

    return (
        <ConfirmDialog
            isOpen={isOpen}
            onClose={onClose}
            onConfirm={onConfirm}
            icon={<Trash2 size={24} />}
            title={t('sidebar.deleteShare') || 'Delete Share Link'}
            message={
                <>
                    {t('sidebar.deleteShareConfirm', { token: shortToken }) ||
                        `Are you sure you want to delete the share link "${shortToken}"?`}
                    <br />
                    {t('delete.warning')}
                </>
            }
        />
    );
};

export default ShareDeleteConfirmModal;
