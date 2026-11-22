import { apiClient, apiUrl, routes } from '../../lib/api';
import type { ChatSessionSummary } from '../../chat/chatSessionsApi';
import type { DesignSystemInput, DesignSystemRow } from '../../chat/types/chatApi.generated';

/** The design page's design systems (design-workspace-2026-11-23.md D3): the app's, then the user's. */
export interface DesignSystemList {
    systems: DesignSystemRow[];
    max_chars: number;
}

export const listDesignSystems = async (): Promise<DesignSystemList> => {
    const response = await apiClient.get(apiUrl(routes.aiChatDesignSystems));
    return { systems: Array.isArray(response.data?.systems) ? response.data.systems : [], max_chars: Number(response.data?.max_chars) || 16000 };
};

export const createDesignSystem = async (input: DesignSystemInput): Promise<DesignSystemRow> => (
    (await apiClient.post(apiUrl(routes.aiChatDesignSystems), input)).data
);

export const updateDesignSystem = async (id: string, input: DesignSystemInput): Promise<DesignSystemRow> => (
    (await apiClient.put(apiUrl(routes.aiChatDesignSystem, { id }), input)).data
);

export const deleteDesignSystem = async (id: string): Promise<void> => {
    await apiClient.delete(apiUrl(routes.aiChatDesignSystem, { id }));
};

/** A version the user made on the canvas, kept in the conversation without the model (D6, D7). */
export const saveDesignVersion = async (
    sessionId: string,
    version: { source: string; html: string; title?: string; made: 'edit' | 'tweaks' },
): Promise<void> => {
    await apiClient.post(apiUrl(routes.aiChatSessionDesigns, { session_id: sessionId }), version);
};

/** Which design system the conversation is made with; answers the conversation. */
export const setSessionDesignSystem = async (sessionId: string, designSystem: string | null): Promise<ChatSessionSummary> => (
    (await apiClient.put(apiUrl(routes.aiChatSessionDesignSystem, { session_id: sessionId }), { design_system: designSystem })).data
);
