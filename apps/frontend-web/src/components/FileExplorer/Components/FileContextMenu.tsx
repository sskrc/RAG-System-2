import React from 'react';
import { Edit2, Info, Share2, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Inode } from '../../../types';
import ContextMenu, { type ContextMenuItem } from '../../common/ContextMenu';

interface FileContextMenuProps {
    file: Inode;
    x: number;
    y: number;
    allowSharing: boolean;
    showDetails: boolean;
    onRename: (file: Inode) => void;
    onDelete: (file: Inode) => void;
    onShare: (file: Inode) => void;
    onDetails: (file: Inode) => void;
    onClose: () => void;
}

/** The explorer's right-click menu of a row: the app's `ContextMenu` with the file's actions. */
const FileContextMenu: React.FC<FileContextMenuProps> = ({
    file,
    x,
    y,
    allowSharing,
    showDetails,
    onRename,
    onDelete,
    onShare,
    onDetails,
    onClose,
}) => {
    const { t } = useTranslation();
    const items: ContextMenuItem[] = [
        { key: 'rename', label: t('explorer.contextMenuRename'), icon: <Edit2 size={16} />, onSelect: () => onRename(file) },
        { key: 'delete', label: t('common.delete'), icon: <Trash2 size={16} />, onSelect: () => onDelete(file), danger: true },
    ];
    if (allowSharing) items.push({ key: 'share', label: t('common.share'), icon: <Share2 size={16} />, onSelect: () => onShare(file) });
    if (showDetails) items.push({ key: 'details', label: t('common.details'), icon: <Info size={16} />, onSelect: () => onDetails(file), separated: true });
    return <ContextMenu x={x} y={y} label={t('explorer.contextMenuLabel', { name: file.name })} items={items} onClose={onClose} />;
};

export default FileContextMenu;
