import type { ComponentType } from 'react';
import { useTranslation } from 'react-i18next';
import { apiUrl, routes } from '../../lib/api';
import type { ChatShareDialogProps } from '../../chat/chatHost';
import LinkShareModal from '../common/LinkShareModal';

/**
 * A conversation's links, as the chat's `ChatHost.ShareDialog`
 * (chat-share-link-2026-11-22.md): whoever opens one reads the conversation,
 * as it is then, with its files and the app's files it showed.
 */
const ChatShareDialog: ComponentType<ChatShareDialogProps> = ({ sessionId, title, onClose }) => {
    const { t } = useTranslation();
    return (
        <LinkShareModal
            title={t('share.chatTitle')}
            subject={title}
            hint={t('share.chatHint')}
            endpoint={apiUrl(routes.aiChatSessionShares, { session_id: sessionId })}
            onClose={onClose}
        />
    );
};

export default ChatShareDialog;
