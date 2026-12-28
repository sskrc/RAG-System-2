import { apiClient, apiUrl, routes } from '../../lib/api';

/** A version the user made on the canvas, kept in the conversation without the model (D6, D7); the new version's id. */
export const saveDesignVersion = async (
    sessionId: string,
    version: { source: string; html: string; title?: string; made: 'edit' | 'tweaks' },
): Promise<{ id: string }> => {
    const response = await apiClient.post<{ simulation: { id: string } }>(apiUrl(routes.aiChatSessionDesigns, { session_id: sessionId }), version);
    return { id: response.data.simulation.id };
};

/**
 * A slide deck of the conversation (`source`: its id) made a new design by the server, without the
 * model (pptx-into-design-2026-12-11.md); the new design's id. Reading and drawing a deck takes a while.
 */
export const importDesign = async (sessionId: string, source: string): Promise<{ id: string }> => {
    const response = await apiClient.post<{ simulation: { id: string } }>(apiUrl(routes.aiChatSessionDesignImport, { session_id: sessionId }), { source }, { timeout: 0 });
    return { id: response.data.simulation.id };
};

/** The forms a design is written out in (chat-attachments-documents-office-2026-11-29.md C2). */
export type DesignExportFormat = 'pdf' | 'png' | 'pptx' | 'docx';

/** The extension of what the server wrote, by its type: PNGs of more than one sheet come as a zip. */
const EXTENSION_BY_TYPE: Record<string, string> = {
    'application/pdf': 'pdf',
    'image/png': 'png',
    'application/zip': 'zip',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
};

/**
 * A design written out by the server: `html` is the page as the canvas draws it
 * (without its scripts, its pictures in it), drawn by the user's browser on the server.
 */
export const exportDesign = async (
    sessionId: string,
    request: { html: string; format: DesignExportFormat; title: string },
): Promise<{ file: Blob; extension: string }> => {
    const response = await apiClient.post<Blob>(apiUrl(routes.aiChatSessionDesignExport, { session_id: sessionId }), request, {
        responseType: 'blob',
        // Drawing and writing out a deck of many slides takes a while.
        timeout: 0,
    });
    const type = String(response.headers['content-type'] ?? '').split(';')[0].trim();
    return { file: response.data, extension: EXTENSION_BY_TYPE[type] ?? request.format };
};
