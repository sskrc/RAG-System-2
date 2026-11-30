import { describe, expect, it } from 'vitest';
import { apiUrl, routes } from '../../../lib/api';
import { officeUrlOf } from '../attachmentOffice';

// chat-attachment-office-2026-11-30.md: the owner's and the link's URL of a
// file of the conversation name where Collabora's WOPI for it is asked.
describe('officeUrlOf', () => {
    it('is the owner route for the owner, and the link route for a visitor', () => {
        const own = apiUrl(routes.aiChatAttachment, { session_id: 's-1', attachment_id: 'abc' });
        expect(officeUrlOf(own)).toBe(apiUrl(routes.aiChatAttachmentOffice, { session_id: 's-1', attachment_id: 'abc' }));
        expect(officeUrlOf(`${own}?preview=1`)).toBe(apiUrl(routes.aiChatAttachmentOffice, { session_id: 's-1', attachment_id: 'abc' }));
        const shared = apiUrl(routes.shareChatAttachment, { token: 'tok', attachment_id: 'file_x' });
        expect(officeUrlOf(shared)).toBe(apiUrl(routes.shareChatAttachmentOffice, { token: 'tok', attachment_id: 'file_x' }));
    });

    it('is nothing for bytes still in hand or a file of the app', () => {
        expect(officeUrlOf('data:application/octet-stream;base64,AAAA')).toBeUndefined();
        expect(officeUrlOf(apiUrl(routes.metadataByUuid, { uuid: 'u-1' }))).toBeUndefined();
    });
});
