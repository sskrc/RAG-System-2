import type { Inode } from '../../types';
import type { PresentedFileItem } from '@rag-system/chat-ui/chatTypes';

// Minimal Inode for the Thumbnail component; real metadata is resolved when the preview opens.
// The id and content version let the thumbnail ask again when the worker has
// made one (PresentedThumbnailSync in RagSystemChat).
export const presentedFileToInode = (file: PresentedFileItem): Inode => ({
    id: file.ino ?? 0,
    content_version: file.content_version ?? undefined,
    parent_id: 0,
    name: file.filename || file.path || 'File',
    kind: file.is_dir ? 'Directory' : 'File',
    size: file.size ?? 0,
    mtime: '',
    file_uuid: file.uuid?.trim() || '',
    acl: { entries: {}, inherit: false, inherit_owner: false },
    owner_uid: 0,
    owner_gid: 0,
    mode: 0,
});
