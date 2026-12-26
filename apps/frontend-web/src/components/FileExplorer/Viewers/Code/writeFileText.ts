import { apiClient, apiUrl, routes } from '../../../../lib/api';

/**
 * Writes the text of a file: through the collaborative session when one is
 * live (the server keeps the merged document, everyone's edits), otherwise
 * the text as given. The one write the text editor and the score viewers'
 * text tab share. Throws when the server refuses it. The sessions' code (Yjs) is
 * asked for here and not imported: every viewer with a text tab brought it along.
 */
export const writeFileText = async (fileUuid: string, text: string): Promise<void> => {
    const { saveCollabDocument } = await import('./collabSession');
    const viaCollab = await saveCollabDocument(fileUuid).catch(() => false);
    if (!viaCollab) await apiClient.put(apiUrl(routes.file, { uuid: fileUuid }), { content: text });
};
