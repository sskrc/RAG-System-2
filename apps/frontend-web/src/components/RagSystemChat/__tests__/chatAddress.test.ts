import { describe, expect, it } from 'vitest';
import { chatSessionFromPath, chatSessionPath } from '../chatAddress';

describe('a conversation\'s address (chat-share-link-2026-11-22.md)', () => {
    it('is /chat/<id>, and reads back', () => {
        expect(chatSessionPath('abc-1')).toBe('/chat/abc-1');
        expect(chatSessionFromPath(chatSessionPath('a/b c'))).toBe('a/b c');
    });

    it('names no conversation on the chat\'s own page or another page', () => {
        expect(chatSessionFromPath('/chat')).toBeNull();
        expect(chatSessionFromPath('/chat/')).toBeNull();
        expect(chatSessionFromPath('/photos/abc')).toBeNull();
        expect(chatSessionFromPath('/chat/%E0%A4%A')).toBeNull();
    });
});
