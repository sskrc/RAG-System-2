import { useContext, type ComponentType } from 'react';
import type { ChatFileThumbnailProps } from '../../chat/chatHost';
import { Thumbnail } from '../FileExplorer/Components/Thumbnail';
import { ShareContext } from '../FileExplorer/Viewers/Common/ShareContext';
import { presentedFileToInode } from './presentedFileInode';

/**
 * The explorer's own thumbnail (or its icon of the kind) as the chat's picture of a file (`ChatHost.FileThumbnail`); under a
 * share (`SharedChat`), read through it.
 */
const RagFileThumbnail: ComponentType<ChatFileThumbnailProps> = ({ file, size }) => {
    const { shareToken } = useContext(ShareContext);
    return <Thumbnail file={presentedFileToInode(file, shareToken)} size={size} />;
};

export default RagFileThumbnail;
