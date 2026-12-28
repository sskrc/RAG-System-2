import React, { Suspense, useEffect, useState } from 'react';
import AIChat from '../../chat/AIChat';
import { currentUrl, navigate, tabFromPath, useLocationValue } from '../../router';
import { chatSessionFromPath, chatSessionPath, isChatFilesView, withoutChatFiles } from './chatAddress';
import { useTheme } from '../../theme';
import { ChatHostContext } from '../../chat/chatHost';
import { ChatTransportContext } from '../../chat/chatTransport';
import { ragChatTransport } from './ragChatTransport';
import RagJobList from './RagJobList';
import { useRagChatHost } from './useRagChatHost';
import styles from './RagSystemChat.module.css';

/**
 * Whether the page is the chat's: the chat says what it shows only there. A
 * conversation found late (the address's, asked of the server) must not pull
 * someone who has gone to another page back.
 */
const onChatPage = () => tabFromPath(window.location.pathname) === 'chat';

/**
 * The canvas of the conversation's designs, beside the chat
 * (chat-design-memory-schedule-2026-11-23.md I2): loaded when it is first opened.
 */
const DesignWorkspace = React.lazy(() => import('../Design/DesignWorkspace'));

/** Every conversation's files, on a page of their own (chat-files-view-2026-12-15.md): loaded when first opened. */
const ChatFilesView = React.lazy(() => import('../ChatFiles/ChatFilesView'));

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
    const addressed = useLocationValue((url) => (followsAddress ? chatSessionFromPath(url.pathname) : null));
    // The conversation on show, as the chat last said.
    const [shown, setShown] = useState<string | null>(null);
    const onActiveSessionChange = (id: string, how: 'chosen' | 'automatic') => {
        setShown(id);
        // A conversation the user chose is a new entry: Back goes to the one before.
        // One opened by itself takes nothing else away: the files' page stays over it (feature-gaps-2026-12-28.md 77).
        if (onChatPage()) navigate(how === 'automatic' ? `${chatSessionPath(id)}${currentUrl().search}` : chatSessionPath(id), { replace: how === 'automatic' });
    };
    // Back on the chat's page with no conversation in the address (the
    // sidebar's link): the address says the one on show.
    // The page of every conversation's files, over the chat, which stays as it was under it.
    const filesOpen = useLocationValue((url) => followsAddress && isChatFilesView(url));
    useEffect(() => {
        if (followsAddress && !addressed && shown && onChatPage()) {
            const url = currentUrl();
            navigate(`${chatSessionPath(shown)}${url.search}`, { replace: true });
        }
    }, [followsAddress, addressed, shown]);
    return (
        <ChatHostContext.Provider value={host}>
            <ChatTransportContext.Provider value={ragChatTransport}>
                <div data-full-bleed={followsAddress ? '' : undefined} className={filesOpen ? styles.underFiles : styles.chat}>
                    <RagJobList>
                    <AIChat
                        {...props}
                        // The side chat (Ctrl+L) is too narrow for a canvas: its pages stay cards.
                        workspace={props.embedded ? undefined : DesignWorkspace}
                        theme={theme}
                        {...(followsAddress ? { openSessionId: addressed, onActiveSessionChange } : {})}
                    />
                    </RagJobList>
                </div>
                {filesOpen && (
                    <Suspense fallback={null}>
                        <ChatFilesView
                            onMenuClick={props.onMenuClick}
                            onClose={() => navigate(withoutChatFiles(currentUrl()))}
                            onOpenSession={(id) => navigate(chatSessionPath(id))}
                        />
                    </Suspense>
                )}
            </ChatTransportContext.Provider>
        </ChatHostContext.Provider>
    );
};

export default RagSystemChat;
