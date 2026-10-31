import type { ReactNode } from 'react';
import { ChatHostContext, type ChatHost } from '../chatHost';
import { fakeChatHost } from './fakeChatHost';

/** `children` inside a host: the test's own, or `fakeChatHost()`. */
export const WithChatHost = ({ host = fakeChatHost(), children }: { host?: ChatHost; children: ReactNode }) => (
    <ChatHostContext.Provider value={host}>{children}</ChatHostContext.Provider>
);
