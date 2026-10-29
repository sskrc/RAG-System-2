import React from 'react';
import { Move } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import PathPickerModal from '../../common/PathPickerModal';

interface MoveToModalProps {
    isOpen: boolean;
    onClose: () => void;
    onMove: (destIno: number) => void;
}

/** The folder to move the chosen items into. */
export const MoveToModal: React.FC<MoveToModalProps> = ({ isOpen, onClose, onMove }) => {
    const { t } = useTranslation();
    return (
        <PathPickerModal
            isOpen={isOpen}
            onClose={onClose}
            pick="folder"
            icon={<Move size={20} />}
            title={t('moveModal.title')}
            submitLabel={t('moveModal.submit')}
            onPick={(picked) => onMove(picked.ino)}
        />
    );
};
