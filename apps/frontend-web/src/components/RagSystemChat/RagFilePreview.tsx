import type { ComponentType } from 'react';
import type { ChatFilePreviewProps } from '@rag-system/chat-ui/chatHost';
import FullPreviewOverlay from '../FileExplorer/FullPreviewOverlay';
import type { Inode } from '../../types';

/**
 * The explorer's own file viewer as the chat's (`ChatHost.FilePreview`).
 *
 * The chat hands back the record `ragChatTransport.fileRecord` read, which is
 * an `Inode`: the chat knows it only as something with a name.
 */
const RagFilePreview: ComponentType<ChatFilePreviewProps> = ({ file, ...rest }) => (
    <FullPreviewOverlay {...rest} file={file as Inode | undefined} />
);

export default RagFilePreview;
