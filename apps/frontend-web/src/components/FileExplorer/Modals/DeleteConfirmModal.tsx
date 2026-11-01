import React from 'react';
import { Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import ConfirmDialog from '@rag-system/ui-kit/components/ConfirmDialog';
import type { Inode } from '../../../types';

type DeleteTarget = Pick<Inode, 'id' | 'name'>;

interface DeleteConfirmModalProps {
    isOpen: boolean;
    onClose: () => void;
    onConfirm: () => void | Promise<unknown>;
    items: DeleteTarget[];
}

const DeleteConfirmModal: React.FC<DeleteConfirmModalProps> = ({ isOpen, onClose, onConfirm, items }) => {
    const { t } = useTranslation();

    return (
        <ConfirmDialog
            isOpen={isOpen}
            onClose={onClose}
            onConfirm={onConfirm}
            icon={<Trash2 size={24} />}
            title={t('delete.title')}
            message={
                <>
                    {items.length > 1
                        ? t('delete.message', { count: items.length })
                        : t('delete.message_single', { name: items[0]?.name })}
                    <br />
                    {t('delete.warning')}
                </>
            }
        />
    );
};

export default DeleteConfirmModal;
