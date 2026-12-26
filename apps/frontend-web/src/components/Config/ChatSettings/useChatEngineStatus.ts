import { useState } from 'react';
import { useVisiblePolling } from '../../../hooks/useVisiblePolling';
import { apiClient, apiUrl, routes } from '../../../lib/api';
import type { ChatEngineStatus } from '../../../types/api.generated';

/** How often the engine's state is read again (the server only reads what the engine keeps). */
const EVERY_MS = 15_000;

/**
 * What the chat's turn engine says of its MCP servers and external APIs
 * (`GET /ai/chat/engine`). null until it has answered, or when it cannot (the
 * rows then show no state).
 */
export function useChatEngineStatus(): ChatEngineStatus | null {
    const [status, setStatus] = useState<ChatEngineStatus | null>(null);
    useVisiblePolling(async (current) => {
        try {
            const response = await apiClient.get<ChatEngineStatus>(apiUrl(routes.aiChatEngine), { timeout: 5000 });
            if (current()) setStatus(response.data);
        } catch {
            if (current()) setStatus(null);
        }
    }, EVERY_MS);
    return status;
}
