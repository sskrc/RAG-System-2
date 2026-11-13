import { useEffect, type ComponentType } from 'react';
import type { ChatFilePreviewProps } from '@sskrc/chat-ui/chatHost';
import FullPreviewOverlay from '../FileExplorer/FullPreviewOverlay';
import { appFileUuid } from './presentedFileInode';

/**
 * The explorer's own file viewer as the chat's (`ChatHost.FilePreview`).
 *
 * The chat hands back the row the files' tool wrote (`AppFile`); the viewer
 * reads the file's own record by the row's `uuid`, RAG-System's field of it.
 * A row without one names no file of the explorer's: nothing is drawn and the
 * chat is told the viewer closed. The viewer itself would take a missing
 * uuid for the root folder and open that.
 */
const RagFilePreview: ComponentType<ChatFilePreviewProps> = ({ file, onClose, ...rest }) => {
    const uuid = appFileUuid(file);
    useEffect(() => {
        if (!uuid) onClose();
    }, [uuid, onClose]);
    if (!uuid) return null;
    return <FullPreviewOverlay {...rest} onClose={onClose} fileUuid={uuid} filename={file.name} />;
};

export default RagFilePreview;
