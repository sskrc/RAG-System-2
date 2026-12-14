import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../../../lib/api';
import { chatFileInode, chatFileUrl, fetchChatFiles, type ChatFileRow } from '../chatFilesApi';
import { chatFilesAddress, isChatFilesView, withoutChatFiles } from '../../RagSystemChat/chatAddress';

// chat-files-view-2026-12-15.md

const row = (over: Partial<ChatFileRow> = {}): ChatFileRow => ({
    id: 'f1', session_id: 's1', session_title: 't', name: 'a.txt', mime: 'text/plain', kind: 'document',
    size: 7, created_at: 1_700_000_000, origin: 'uploaded', ...over,
});

afterEach(() => vi.restoreAllMocks());

describe('a conversation file as the explorer draws it', () => {
    it('is read through its conversation, with the date it came', () => {
        const inode = chatFileInode(row(), 4);
        expect(inode.id).toBe(5);
        expect(inode.kind).toBe('File');
        expect(inode.mtime).toBe(new Date(1_700_000_000_000).toISOString());
        expect(inode.content_url).toBe(chatFileUrl(row()));
        expect(inode.content_url).toContain('/ai/chat/sessions/s1/attachments/f1');
    });

    it('has a thumbnail when it is a picture, and no explorer uuid otherwise', () => {
        expect(chatFileInode(row(), 0)).toMatchObject({ file_uuid: '' });
        expect(chatFileInode(row(), 0).thumbnail_url).toBeUndefined();
        const picture = chatFileInode(row({ name: 'p.png', mime: 'image/png' }), 0);
        expect(picture.file_uuid).toBe('f1');
        expect(picture.thumbnail_url).toContain('preview=1');
    });
});

describe('the list of conversation files', () => {
    it('is read page by page until the server says there is no more', async () => {
        const asked: string[] = [];
        vi.spyOn(apiClient, 'get').mockImplementation(async (url: string) => {
            asked.push(url);
            return url.includes('before=')
                ? { data: { files: [row({ id: 'f2' })], next: null } }
                : { data: { files: [row()], next: '1700000000:f1' } };
        });
        const { files, more } = await fetchChatFiles();
        expect(files.map((file) => file.id)).toEqual(['f1', 'f2']);
        expect(more).toBe(false);
        expect(asked[0]).toContain('/ai/chat/files');
        expect(decodeURIComponent(asked[1])).toContain('before=1700000000:f1');
    });
});

describe('the address of the files page', () => {
    it('opens over the conversation on show, and closes back to it', () => {
        expect(chatFilesAddress(new URL('http://x/chat/abc'))).toBe('/chat/abc?view=files');
        expect(chatFilesAddress(new URL('http://x/explorer?file=1'))).toBe('/chat?view=files');
        const open = new URL('http://x/chat/abc?view=files&from=uploaded&chat=s1&as=grid');
        expect(isChatFilesView(open)).toBe(true);
        expect(withoutChatFiles(open)).toBe('/chat/abc');
        expect(isChatFilesView(new URL('http://x/chat/abc'))).toBe(false);
    });
});
