import { describe, expect, it } from 'vitest';
import type { AiBackendsReport } from '../../../../types/api.generated';
import { anyPinned, CHAT_SERVER_SETTINGS } from '../aiBackendsReport';

const pinning = (...keys: string[]) => ({ pinned: keys.map((key) => ({ key, env: key.toUpperCase() })) }) as unknown as AiBackendsReport;

// ai-chat-settings-s1-2026-11-12.md: a setting of the chat server's part that the environment sets locks the part.
describe('the chat server part is locked', () => {
    it('by any one of its settings the environment sets', () => {
        expect(CHAT_SERVER_SETTINGS).toEqual(['ai_chat_url', 'ai_chat_token', 'ai_chat_allow_plaintext']);
        for (const key of CHAT_SERVER_SETTINGS) {
            expect(anyPinned(pinning(key), CHAT_SERVER_SETTINGS), key).toBe(true);
        }
    });

    it('by none of the others, nor before the report is read', () => {
        expect(anyPinned(pinning('ai_router_url', 'ai_router_token', 'ai_assignments'), CHAT_SERVER_SETTINGS)).toBe(false);
        expect(anyPinned(undefined, CHAT_SERVER_SETTINGS)).toBe(false);
    });
});
