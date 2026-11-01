import React from 'react';
import AIChat from '@rag-system/chat-ui/AIChat';
import { ChatHostContext } from '@rag-system/chat-ui/chatHost';
import { ChatTransportContext } from '@rag-system/chat-ui/chatTransport';
import { ragChatTransport } from './ragChatTransport';
import { useRagChatHost } from './useRagChatHost';

type RagSystemChatProps = React.ComponentProps<typeof AIChat>;

/**
 * The AI chat as RAG-System holds it: `AIChat` with RAG-System's own pieces
 * (`useRagChatHost`) as its host and RAG-System's server (`ragChatTransport`)
 * as its transport. The chat's two places, its tab and the file
 * preview's Ctrl+L panel, both mount this, never `AIChat` itself
 * (chatMount.test.ts).
 */
const RagSystemChat: React.FC<RagSystemChatProps> = (props) => {
    const host = useRagChatHost();
    return (
        <ChatHostContext.Provider value={host}>
            <ChatTransportContext.Provider value={ragChatTransport}>
                <AIChat {...props} />
            </ChatTransportContext.Provider>
        </ChatHostContext.Provider>
    );
};

export default RagSystemChat;
