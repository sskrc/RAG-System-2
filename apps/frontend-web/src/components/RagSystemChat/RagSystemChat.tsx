import React from 'react';
import AIChat from '@sskrc/chat-ui/AIChat';
import { useTheme } from '@sskrc/ui-kit/theme';
import { ChatHostContext } from '@sskrc/chat-ui/chatHost';
import { ChatTransportContext } from '@sskrc/chat-ui/chatTransport';
import { ragChatTransport } from './ragChatTransport';
import { useRagChatHost } from './useRagChatHost';

type RagSystemChatProps = React.ComponentProps<typeof AIChat>;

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
const RagSystemChat: React.FC<RagSystemChatProps> = (props) => {
    const host = useRagChatHost();
    const { theme } = useTheme();
    return (
        <ChatHostContext.Provider value={host}>
            <ChatTransportContext.Provider value={ragChatTransport}>
                <AIChat {...props} theme={theme} />
            </ChatTransportContext.Provider>
        </ChatHostContext.Provider>
    );
};

export default RagSystemChat;
