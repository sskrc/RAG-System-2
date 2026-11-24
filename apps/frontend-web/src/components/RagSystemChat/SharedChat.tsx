import { useContext, useMemo } from 'react';
import ChatReadOnlyView from '../../chat/ChatReadOnlyView';
import { ChatHostContext, type ChatHost } from '../../chat/chatHost';
import { ChatTransportContext } from '../../chat/chatTransport';
import { useTheme } from '../../theme';
import { PlantUmlServerContext } from '../Markdown/plantUmlServer';
import { ShareProvider } from '../FileExplorer/Viewers/Common/ShareProvider';
import RagFilePreview from './RagFilePreview';
import RagAttachmentPreview from './RagAttachmentPreview';
import RagFileThumbnail from './RagFileThumbnail';
import RagBackLayer from './RagBackLayer';
import { RAG_CARD_KINDS } from './ragCardKinds';
import { RAG_CHAT_TOOLS } from './fileToolLabels';
import { RAG_CHAT_WORDS, SIMULATION_PAGE } from './useRagChatHost';
import { sharedChatTransport } from './sharedChatTransport';

/**
 * A conversation shared by link, as its visitor reads it
 * (chat-share-link-2026-11-22.md): `ChatReadOnlyView` with the share's
 * transport, and RAG-System's viewer and thumbnails reading the files the
 * conversation showed through the same share (`ShareProvider`). The visitor
 * is no one: no jobs, no picker, no way into the explorer.
 */
const SharedChat = ({ token }: { token: string }) => {
    const { theme } = useTheme();
    const plantUmlServer = useContext(PlantUmlServerContext);
    const transport = useMemo(() => sharedChatTransport(token), [token]);
    const host = useMemo<ChatHost>(() => ({
        user: null,
        fullAccessEnabled: false,
        FilePreview: RagFilePreview,
        AttachmentPreview: RagAttachmentPreview,
        FileThumbnail: RagFileThumbnail,
        BackLayer: RagBackLayer,
        cardKinds: RAG_CARD_KINDS,
        tools: RAG_CHAT_TOOLS,
        words: RAG_CHAT_WORDS,
        simulationPage: SIMULATION_PAGE,
        plantUmlServer,
    }), [plantUmlServer]);
    return (
        <ShareProvider shareToken={token}>
            <ChatHostContext.Provider value={host}>
                <ChatTransportContext.Provider value={transport}>
                    <ChatReadOnlyView theme={theme} />
                </ChatTransportContext.Provider>
            </ChatHostContext.Provider>
        </ShareProvider>
    );
};

export default SharedChat;
