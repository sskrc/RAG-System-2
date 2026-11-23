import { apiClient, apiUrl, routes } from '../../lib/api';

/** A version the user made on the canvas, kept in the conversation without the model (D6, D7). */
export const saveDesignVersion = async (
    sessionId: string,
    version: { source: string; html: string; title?: string; made: 'edit' | 'tweaks' },
): Promise<void> => {
    await apiClient.post(apiUrl(routes.aiChatSessionDesigns, { session_id: sessionId }), version);
};
