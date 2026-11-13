import type { ComponentType } from 'react';
import type { ChatFileThumbnailProps } from '@sskrc/chat-ui/chatHost';
import { Thumbnail } from '../FileExplorer/Components/Thumbnail';
import { presentedFileToInode } from './presentedFileInode';

/** The explorer's own thumbnail (or its icon of the kind) as the chat's picture of a file (`ChatHost.FileThumbnail`). */
const RagFileThumbnail: ComponentType<ChatFileThumbnailProps> = ({ file, size }) => (
    <Thumbnail file={presentedFileToInode(file)} size={size} />
);

export default RagFileThumbnail;
