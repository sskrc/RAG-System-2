import { apiClient, apiUrl, routes } from '../../lib/api';
import type { Inode } from '../../types';

/*
 * The files of the user's AI conversations (chat-files-view-2026-12-15.md):
 * what they attached and what the tools made, from every conversation at
 * once (`GET /api/fs/ai/chat/files`). Their bytes are read through their own
 * conversation, as the chat reads them (chat-file-isolation-2026-11-20.md):
 * there is no door to a file without its conversation.
 */

/** Who brought the file into the conversation. */
export type ChatFileOrigin = 'uploaded' | 'generated';

/** One file of a conversation, as the server lists it. */
export interface ChatFileRow {
    id: string;
    session_id: string;
    /** The conversation's title; empty until it has one. */
    session_title: string;
    name: string;
    mime: string;
    kind: string;
    size: number;
    /** Seconds since the epoch. */
    created_at: number;
    origin: ChatFileOrigin;
}

interface ChatFileList {
    files: ChatFileRow[];
    /** The page after this one (`before`), or null at the end. */
    next: string | null;
}

/** How many rows one request asks for, and the most the screen holds. */
const PAGE_SIZE = 500;
export const MAX_LISTED_FILES = 5000;

/**
 * Every file, newest first, page by page up to `MAX_LISTED_FILES`; `more`
 * says there were more than that. The screen sorts and filters what it has.
 */
export const fetchChatFiles = async (signal?: AbortSignal): Promise<{ files: ChatFileRow[]; more: boolean }> => {
    const files: ChatFileRow[] = [];
    let before: string | null = null;
    do {
        const query: Record<string, string | number> = { limit: PAGE_SIZE };
        if (before) query.before = before;
        const response: { data: ChatFileList } = await apiClient.get<ChatFileList>(apiUrl(routes.aiChatFiles, { query }), { signal });
        files.push(...response.data.files);
        before = response.data.next;
    } while (before && files.length < MAX_LISTED_FILES);
    return { files, more: before !== null };
};

/** The bytes of a file, through its conversation; `preview`: the lighter picture of an image. */
export const chatFileUrl = (file: Pick<ChatFileRow, 'id' | 'session_id'>, preview = false) => {
    const url = apiUrl(routes.aiChatAttachment, { session_id: file.session_id, attachment_id: file.id });
    return preview ? `${url}?preview=1` : url;
};

/** Copy a file into a folder of the user's (`parent_path`); the answer is where it went. */
export const saveChatFile = async (file: Pick<ChatFileRow, 'id' | 'session_id'>, parentPath: string): Promise<string> => {
    const response = await apiClient.post<{ path: string }>(
        apiUrl(routes.aiChatAttachmentSave, { session_id: file.session_id, attachment_id: file.id }),
        { parent_path: parentPath },
    );
    return response.data.path;
};

const isPicture = (file: ChatFileRow) => file.mime.toLowerCase().startsWith('image/') || file.kind === 'image';

/**
 * A row as the explorer's list and grid draw it (as the share page does for
 * its items): `id` is its place in the list, the date is when it came into
 * the conversation. A picture has its lighter picture as the thumbnail (and
 * the row's id as its uuid, which the list asks for before it draws one);
 * any other file has no uuid, so the list draws its icon and never asks the
 * explorer's thumbnail route for an id that is not the explorer's.
 */
export const chatFileInode = (file: ChatFileRow, index: number): Inode => ({
    id: index + 1,
    parent_id: 0,
    name: file.name,
    kind: 'File',
    size: file.size,
    mtime: new Date(file.created_at * 1000).toISOString(),
    file_uuid: isPicture(file) ? file.id : '',
    acl: { entries: {}, inherit: false, inherit_owner: false },
    owner_uid: 0,
    owner_gid: 0,
    mode: 0,
    mime_type: file.mime,
    content_url: chatFileUrl(file),
    ...(isPicture(file) ? { thumbnail_url: chatFileUrl(file, true), preview_url: chatFileUrl(file, true) } : {}),
});
