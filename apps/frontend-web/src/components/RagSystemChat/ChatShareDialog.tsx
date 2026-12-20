import { useEffect, useState, type ComponentType } from 'react';
import { useTranslation } from 'react-i18next';
import { apiUrl, routes } from '../../lib/api';
import type { ChatShareDialogProps } from '../../chat/chatHost';
import LinkShareModal from '../common/LinkShareModal';
import { watchUserNews } from '../../lib/userNews';

/**
 * A conversation's links, as the chat's `ChatHost.ShareDialog`
 * (chat-share-link-2026-11-22.md): whoever opens one reads the conversation,
 * as it is then, with its files and the app's files it showed.
 */
const ChatShareDialog: ComponentType<ChatShareDialogProps> = ({ sessionId, title, onClose }) => {
    const { t } = useTranslation();
    // A link made or taken away on another screen, or by the model, shows (code-leftovers-2026-12-20.md L11).
    const [heard, setHeard] = useState(0);
    useEffect(() => watchUserNews({
        onItem: (item) => {
            if (item.type === 'chat_settings' && item.change === 'shares') setHeard((count) => count + 1);
        },
        onResync: () => setHeard((count) => count + 1),
    }), []);
    return (
        <LinkShareModal
            title={t('share.chatTitle')}
            subject={title}
            hint={t('share.chatHint')}
            endpoint={apiUrl(routes.aiChatSessionShares, { session_id: sessionId })}
            reloadKey={heard}
            onClose={onClose}
        />
    );
};

export default ChatShareDialog;
