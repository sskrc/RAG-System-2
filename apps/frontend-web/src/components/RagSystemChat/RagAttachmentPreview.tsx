import { useContext, type ComponentType } from 'react';
import type { ChatAttachmentPreviewProps } from '../../chat/chatHost';
import LazyPreviewOverlay from '../FileExplorer/LazyPreviewOverlay';
import { ShareContext } from '../FileExplorer/Viewers/Common/ShareContext';
import { officeUrlOf } from './attachmentOffice';

/**
 * The explorer's own file viewer for a file of the conversation
 * (`ChatHost.AttachmentPreview`, chat-attachment-viewer-2026-11-24.md).
 *
 * A file of the explorer's (a job's output, `appFileId`) opens as the explorer
 * opens it, by its uuid, through the share when there is one (`SharedChat`).
 * Any other file is the conversation's: it opens from the URL the chat gave,
 * with only its bytes (`DetachedFile`): nothing is written back, and a viewer
 * that needs the server's reading of an explorer's file is not offered. Under
 * a share it still goes with the share's token: what a viewer asks of the
 * server beside the bytes (a video's storyboard) then goes to the share's
 * routes and finds nothing, instead of to the owner's, which a visitor is
 * refused. An Office file of the conversation opens in Collabora, read
 * only, through the conversation's own WOPI (`officeUrlOf`).
 */
const RagAttachmentPreview: ComponentType<ChatAttachmentPreviewProps> = ({ attachment, url, playback, ...rest }) => {
    const { shareToken } = useContext(ShareContext);
    // The chat's player's place in the sound: the explorer's player goes on from it (chat-mini-player-seamless-2026-12-15.md).
    const openAt = playback ? { seconds: playback.seconds, handoff: { playing: playback.playing, onLeave: playback.onLeave } } : undefined;
    if (attachment.appFileId) {
        return <LazyPreviewOverlay {...rest} openAt={openAt} fileUuid={attachment.appFileId} filename={attachment.name} shareToken={shareToken} />;
    }
    return (
        <LazyPreviewOverlay
            {...rest}
            openAt={openAt}
            filename={attachment.name}
            shareToken={shareToken}
            detachedFile={{ id: attachment.id, url, size: attachment.size, mime: attachment.mime || undefined, office: officeUrlOf(url) }}
        />
    );
};

export default RagAttachmentPreview;
