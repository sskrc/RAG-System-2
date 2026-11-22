import { describe, expect, it } from 'vitest';
import { sharedChatTransport } from '../sharedChatTransport';

describe('the transport of a shared conversation (chat-share-link-2026-11-22.md)', () => {
    it('reads the conversation\'s files and the app\'s files through the share', () => {
        const transport = sharedChatTransport('tok');
        expect(transport.attachmentUrl('att-1', 'ignored')).toBe('/api/v1/public/shares/tok/chat/attachments/att-1');
        expect(transport.attachmentPreviewUrl?.('att-1', 'ignored')).toBe('/api/v1/public/shares/tok/chat/attachments/att-1?preview=1');
        expect(transport.fileUrl('uuid-2')).toBe('/api/v1/public/shares/tok/files/uuid-2');
    });

    it('refuses what would change the conversation', async () => {
        const transport = sharedChatTransport('tok');
        await expect(transport.truncateSession('x', 1)).rejects.toThrow();
        await expect(transport.deleteSession('x')).rejects.toThrow();
        await expect(transport.listSessions()).rejects.toThrow();
    });
});
