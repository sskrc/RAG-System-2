import type { ReactNode } from 'react';
import type { ChatJob } from '../types/chatJobs.generated';
import { ChatHostContext, ChatHostJobListContext, type ChatHost } from '../chatHost';
import { ChatTransportContext, type ChatTransport } from '../chatTransport';
import { fakeChatHost } from './fakeChatHost';
import { fakeChatTransport } from './fakeChatTransport';

const NO_JOBS: readonly ChatJob[] = [];

/** `children` inside a host and a transport: the test's own, or `fakeChatHost()` and `fakeChatTransport()`; `jobs` are the ones the host follows. */
export const WithChatHost = ({
    host = fakeChatHost(),
    transport = fakeChatTransport(),
    jobs = NO_JOBS,
    children,
}: { host?: ChatHost; transport?: ChatTransport; jobs?: readonly ChatJob[]; children: ReactNode }) => (
    <ChatHostContext.Provider value={host}>
        <ChatHostJobListContext.Provider value={jobs}>
            <ChatTransportContext.Provider value={transport}>{children}</ChatTransportContext.Provider>
        </ChatHostJobListContext.Provider>
    </ChatHostContext.Provider>
);
