import { describe, expect, it } from 'vitest';
import { CHAT_TOOLS } from '../../../chat/types/chatTools.generated';
import { FILE_TOOLS } from '../../../types/fileTools.generated';
import { FILE_TOOL_LABELS, RAG_CHAT_TOOLS } from '../fileToolLabels';

describe('the files tools RAG-System offers a turn', () => {
    // The chat shows a tool by the app's own words (`ChatHost.tools`), so a tool
    // added to the server's table without a name is found here.
    it('are named in both languages by the app\'s own words', () => {
        const missing = Object.keys(FILE_TOOLS).flatMap((tool) => [
            ...(FILE_TOOL_LABELS[tool]?.ja ? [] : [`ja:${tool}`]),
            ...(FILE_TOOL_LABELS[tool]?.en ? [] : [`en:${tool}`]),
        ]);
        expect(missing).toEqual([]);
        expect(Object.keys(FILE_TOOL_LABELS).filter((tool) => !(tool in FILE_TOOLS))).toEqual([]);
    });

    it('go to the chat with their names and guide groups', () => {
        for (const tool of Object.keys(FILE_TOOLS)) {
            expect(RAG_CHAT_TOOLS[tool]?.labels, tool).toEqual(FILE_TOOL_LABELS[tool]);
            expect((RAG_CHAT_TOOLS[tool] as { guideGroup?: { id: string } } | undefined)?.guideGroup?.id, tool).toBeDefined();
        }
    });

    it('take no name of a tool AI-Router runs', () => {
        for (const tool of Object.keys(FILE_TOOLS)) expect(CHAT_TOOLS[tool], tool).toBeUndefined();
    });
});
