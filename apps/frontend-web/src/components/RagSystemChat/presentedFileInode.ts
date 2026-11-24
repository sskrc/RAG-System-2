import type { Inode } from '../../types';
import { apiUrl, routes } from '../../lib/api';
import type { AppFile } from '../../chat/chatTypes';
import type { PreviewOpenAt } from '../FileExplorer/Preview/previewTypes';

/** A field of the row that is the app's own (`uuid`, `content_version`), when it is of the type asked. */
const own = <T extends 'string' | 'number'>(file: AppFile, field: string, type: T): (T extends 'string' ? string : number) | undefined => {
    const value = file[field];
    return (typeof value === type ? value : undefined) as (T extends 'string' ? string : number) | undefined;
};

/**
 * Where in its file a row of an answer's sources is (the search's fields of
 * the hit, RAG-System's own: `line_start`, `page_start`, `start_seconds`), as
 * the preview opens the file there (chat-answer-sources-2026-11-24.md). A row
 * that says none opens the file as it always does.
 */
export const appFileOpenAt = (file: AppFile): PreviewOpenAt | undefined => {
    const whole = (field: string) => {
        const value = own(file, field, 'number');
        return value !== undefined && Number.isInteger(value) && value >= 1 ? value : undefined;
    };
    const seconds = own(file, 'start_seconds', 'number');
    const at: PreviewOpenAt = {
        ...(whole('line_start') !== undefined ? { line: whole('line_start') } : {}),
        ...(whole('page_start') !== undefined ? { page: whole('page_start') } : {}),
        ...(seconds !== undefined && Number.isFinite(seconds) && seconds >= 0 ? { seconds } : {}),
    };
    return Object.keys(at).length > 0 ? at : undefined;
};

/** The explorer's id of the file a row of the chat names: the row's `uuid`, a field of RAG-System's own. */
export const appFileUuid = (file: AppFile): string => own(file, 'uuid', 'string')?.trim() ?? '';

// Minimal Inode for the Thumbnail component; real metadata is resolved when the preview opens.
// The row's id is the inode's number (as a string: the chat's ids are strings), and with
// the content version it lets the thumbnail ask again when the worker has made one
// (PresentedThumbnailSync in RagSystemChat). Under a share (`shareToken`) the
// thumbnail is the share's.
export const presentedFileToInode = (file: AppFile, shareToken?: string): Inode => ({
    id: Number(file.id) || 0,
    content_version: own(file, 'content_version', 'number'),
    parent_id: 0,
    name: file.name || 'File',
    kind: file.kind === 'folder' ? 'Directory' : 'File',
    size: file.size ?? 0,
    mtime: '',
    file_uuid: appFileUuid(file),
    ...(shareToken && appFileUuid(file) && file.kind !== 'folder'
        ? { thumbnail_url: apiUrl(routes.fileThumbnail, { uuid: appFileUuid(file) }, { share: shareToken }) }
        : {}),
    acl: { entries: {}, inherit: false, inherit_owner: false },
    owner_uid: 0,
    owner_gid: 0,
    mode: 0,
});
