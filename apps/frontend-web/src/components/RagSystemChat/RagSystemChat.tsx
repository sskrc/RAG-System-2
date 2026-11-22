import React, { useEffect, useState } from 'react';
import AIChat from '../../chat/AIChat';
import { navigate, tabFromPath, useLocationValue } from '../../router';
import { chatSessionFromPath, chatSessionPath, type ChatTab } from './chatAddress';
import { useTheme } from '../../theme';
import { ChatHostContext } from '../../chat/chatHost';
import { ChatTransportContext } from '../../chat/chatTransport';
import { ragChatTransport } from './ragChatTransport';
import { useRagChatHost } from './useRagChatHost';

/**
 * Whether the page is this chat's (the chat's, or the design page's): the chat
 * says what it shows only there. A conversation found late (the address's,
 * asked of the server) must not pull someone who has gone to another page back.
 */
const onPage = (tab: ChatTab) => tabFromPath(window.location.pathname) === tab;

type RagSystemChatProps = Omit<React.ComponentProps<typeof AIChat>, 'openSessionId' | 'onActiveSessionChange'> & {
    /**
     * The chat's tab: the conversation on show is the page's address
     * (`/chat/<id>`, chat-share-link-2026-11-22.md). The Ctrl+L panel leaves
     * the address to the page it is on.
     */
    followsAddress?: boolean;
};

/**
 * The AI chat as RAG-System holds it: `AIChat` with RAG-System's own pieces
 * (`useRagChatHost`) as its host and RAG-System's server (`ragChatTransport`)
 * as its transport. The chat's two places, its tab and the file
 * preview's Ctrl+L panel, both mount this, never `AIChat` itself
 * (chatMount.test.ts).
 *
 * The chat reads no `<html data-theme>` and keeps no theme of its own: the
 * theme it paints is the `theme` it is given, which here is the one the app
 * paints (the colours of the two themes are chatTheme.css's). Left out, it
 * would be dark in a light app (ai-chat-v0-2-0-adoption-2026-11-15.md).
 */
const RagSystemChat: React.FC<RagSystemChatProps> = ({ followsAddress = false, ...props }) => {
    const host = useRagChatHost();
    const { theme } = useTheme();
    // The design page's conversations are its own, at its own address.
    const tab: ChatTab = props.kind === 'design' ? 'design' : 'chat';
    const addressed = useLocationValue((url) => (followsAddress ? chatSessionFromPath(url.pathname, tab) : null));
    // The conversation on show, as the chat last said.
    const [shown, setShown] = useState<string | null>(null);
    const onActiveSessionChange = (id: string, how: 'chosen' | 'automatic') => {
        setShown(id);
        // A conversation the user chose is a new entry: Back goes to the one before.
        if (onPage(tab)) navigate(chatSessionPath(id, tab), { replace: how === 'automatic' });
    };
    // Back on the chat's page with no conversation in the address (the
    // sidebar's link): the address says the one on show.
    useEffect(() => {
        if (followsAddress && !addressed && shown && onPage(tab)) navigate(chatSessionPath(shown, tab), { replace: true });
    }, [followsAddress, addressed, shown, tab]);
    return (
        <ChatHostContext.Provider value={host}>
            <ChatTransportContext.Provider value={ragChatTransport}>
                <AIChat
                    {...props}
                    theme={theme}
                    {...(followsAddress ? { openSessionId: addressed, onActiveSessionChange } : {})}
                />
            </ChatTransportContext.Provider>
        </ChatHostContext.Provider>
    );
};

export default RagSystemChat;
