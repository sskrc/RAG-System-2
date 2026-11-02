import { describe, expect, it } from 'vitest';
import { resources as chat } from '@rag-system/chat-ui/locales';
import { CHAT_TOOLS } from '@rag-system/ai-types/chatTools';
import { FILE_TOOLS } from '../../../types/fileTools.generated';

describe('the files tools RAG-System offers a turn', () => {
    // The chat names a tool by `chat.tools.<name>`, a key made at run time, so
    // the catalogs' own check of `t()` calls cannot see a tool added to the
    // server's table. AI-Router's tools are the chat's own test.
    it('are named in both languages by the chat\'s words', () => {
        const missing = Object.keys(FILE_TOOLS).flatMap((tool) => [
            ...((chat.ja.chat.tools as Record<string, string>)[tool] ? [] : [`ja:${tool}`]),
            ...((chat.en.chat.tools as Record<string, string>)[tool] ? [] : [`en:${tool}`]),
        ]);
        expect(missing).toEqual([]);
    });

    it('take no name of a tool AI-Router runs', () => {
        for (const tool of Object.keys(FILE_TOOLS)) expect(CHAT_TOOLS[tool], tool).toBeUndefined();
    });
});
