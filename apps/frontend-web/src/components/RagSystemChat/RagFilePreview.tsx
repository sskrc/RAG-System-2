import { useContext, useEffect, type ComponentType } from 'react';
import type { ChatFilePreviewProps } from '../../chat/chatHost';
import FullPreviewOverlay from '../FileExplorer/FullPreviewOverlay';
import { ShareContext } from '../FileExplorer/Viewers/Common/ShareContext';
import { appFileOpenAt, appFileUuid } from './presentedFileInode';

/**
 * The explorer's own file viewer as the chat's (`ChatHost.FilePreview`).
 *
 * The chat hands back the row the files' tool wrote (`AppFile`); the viewer
 * reads the file's own record by the row's `uuid`, RAG-System's field of it.
 * A row without one names no file of the explorer's: nothing is drawn and the
 * chat is told the viewer closed. The viewer itself would take a missing
 * uuid for the root folder and open that.
 *
 * Under a share (a conversation shared by link, `SharedChat`) the file is
 * read through it: the visitor is signed in as no one.
 *
 * A row of an answer's sources says where in the file its hit is (the search's
 * `line_start`, `page_start`, `start_seconds`): the file opens there.
 */
const RagFilePreview: ComponentType<ChatFilePreviewProps> = ({ file, onClose, ...rest }) => {
    const uuid = appFileUuid(file);
    const { shareToken } = useContext(ShareContext);
    useEffect(() => {
        if (!uuid) onClose();
    }, [uuid, onClose]);
    if (!uuid) return null;
    return <FullPreviewOverlay {...rest} onClose={onClose} fileUuid={uuid} filename={file.name} shareToken={shareToken} openAt={appFileOpenAt(file)} />;
};

export default RagFilePreview;
