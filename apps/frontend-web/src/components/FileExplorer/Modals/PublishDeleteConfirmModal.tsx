import React from 'react';
import { Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import ConfirmDialog from '@rag-system/ui-kit/components/ConfirmDialog';

interface PublishDeleteConfirmModalProps {
    isOpen: boolean;
    onClose: () => void;
    onConfirm: () => void | Promise<unknown>;
    slug: string;
}

const PublishDeleteConfirmModal: React.FC<PublishDeleteConfirmModalProps> = ({ isOpen, onClose, onConfirm, slug }) => {
    const { t } = useTranslation();
    const shortSlug = (slug || '').substring(0, 10).toUpperCase();

    return (
        <ConfirmDialog
            isOpen={isOpen}
            onClose={onClose}
            onConfirm={onConfirm}
            icon={<Trash2 size={24} />}
            title={t('sidebar.deletePublish') || 'Delete Published Page'}
            message={
                <>
                    {t('sidebar.deletePublishConfirm', { slug: shortSlug }) ||
                        `Are you sure you want to delete the published page "${shortSlug}"?`}
                    <br />
                    {t('delete.warning')}
                </>
            }
        />
    );
};

export default PublishDeleteConfirmModal;
