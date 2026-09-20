import type { Inode } from '../../types';
import { api, apiClient } from '../../lib/api';
import type { Message, PresentedFileItem, SourceItem, TodoItem, TodoStatus } from './chatTypes';

/**
 * Merging the pieces that arrive across a streamed answer.
 *
 * Sources and presented files come in over several chunks and must be
 * de-duplicated as they land, and the timeline needs to know whether a
 * message has anything to show yet.
 */

export const mergeSources = (existing: SourceItem[] = [], incoming: SourceItem[] = []) => {
    const merged: SourceItem[] = [];
    const seen = new Set<string>();
    [...existing, ...incoming].forEach((source) => {
        const key = source.source_key || `${source.uuid}:${source.unit_index ?? 'x'}:${source.unit_type ?? 'x'}`;
        if (seen.has(key)) return;
        seen.add(key);
        merged.push(source);
    });
    return merged;
};

export const mergePresentedFiles = (existing: PresentedFileItem[] = [], incoming: PresentedFileItem[] = []) => {
    const merged: PresentedFileItem[] = [];
    const seen = new Set<string>();
    [...existing, ...incoming].forEach((file) => {
        const path = String(file?.path || '').trim();
        const uuid = String(file?.uuid || '').trim();
        if (!path && !uuid) return;
        const key = path || uuid;
        if (seen.has(key)) return;
        seen.add(key);
        merged.push({
            ...file,
            path,
            uuid: uuid || undefined,
            filename: file.filename || path.split('/').filter(Boolean).pop() || path || 'File',
        });
    });
    return merged;
};

// Minimal Inode for the Thumbnail component; real metadata is resolved when the preview opens.
export const presentedFileToInode = (file: PresentedFileItem): Inode => ({
    id: 0,
    parent_id: 0,
    name: file.filename || file.path || 'File',
    kind: file.is_dir ? 'Directory' : 'File',
    size: file.size ?? 0,
    mtime: '',
    file_uuid: file.uuid?.trim() || null,
    acl: { entries: {}, inherit: false, inherit_owner: false },
    owner_uid: 0,
    owner_gid: 0,
    mode: 0,
});

export const resolvePresentedFileInode = async (token: string): Promise<Inode | undefined> => {
    try {
        const resp = await apiClient.get(api.fs(`metadata/uuid/${encodeURIComponent(token)}`));
        return resp.data as Inode;
    } catch {
        if (!/^\d+$/.test(token)) return undefined;
        try {
            const resp = await apiClient.get(api.fs(`metadata/${token}`));
            return resp.data as Inode;
        } catch {
            return undefined;
        }
    }
};

/**
 * Files an executed download reported (`uploaded`), as cards. The click path
 * built these inline; the auto-approved path gets them from the tool event,
 * so both read the same shape here.
 */
export const presentedFilesFromUploaded = (uploaded: unknown): PresentedFileItem[] => {
    if (!Array.isArray(uploaded)) return [];
    return uploaded
        .map((item): PresentedFileItem | null => {
            if (!item || typeof item !== 'object') return null;
            const typed = item as Record<string, unknown>;
            const path = String(typed.path || typed.virtual_path || '').trim();
            if (!path) return null;
            const uuid = String(typed.uuid || typed.file_uuid || '').trim();
            return {
                path,
                filename: String(
                    typed.filename
                    || typed.name
                    || path.split('/').filter(Boolean).pop()
                    || path,
                ),
                uuid: uuid || undefined,
                kind: typeof typed.kind === 'string' ? typed.kind : undefined,
                size: typeof typed.size === 'number' ? typed.size : undefined,
                is_dir: typeof typed.is_dir === 'boolean' ? typed.is_dir : undefined,
            };
        })
        .filter((item): item is PresentedFileItem => item !== null);
};

const TODO_STATUSES: TodoStatus[] = ['pending', 'in_progress', 'completed', 'cancelled'];

/** The `todo` event's items, dropping anything malformed. */
export const todoItemsFromPayload = (items: unknown): TodoItem[] => {
    if (!Array.isArray(items)) return [];
    return items
        .map((item, index): TodoItem | null => {
            if (!item || typeof item !== 'object') return null;
            const typed = item as Record<string, unknown>;
            const content = typeof typed.content === 'string' ? typed.content.trim() : '';
            if (!content) return null;
            const status = TODO_STATUSES.includes(typed.status as TodoStatus) ? typed.status as TodoStatus : 'pending';
            const priority = typed.priority === 'high' || typed.priority === 'medium' || typed.priority === 'low'
                ? typed.priority
                : undefined;
            return {
                id: typeof typed.id === 'string' && typed.id.trim() ? typed.id.trim() : `t${index + 1}`,
                content,
                status,
                ...(priority ? { priority } : {}),
            };
        })
        .filter((item): item is TodoItem => item !== null)
        .slice(0, 30);
};

export const messageHasTimelineThinking = (message: Message) => (
    (message.toolTrace || []).some((trace) => trace.type === 'thinking' && Boolean((trace.content || '').trim()))
);

export const messageHasTimelineActivity = (message: Message) => (
    Boolean(message.content.trim())
    || Boolean((message.thinking || '').trim())
    || Boolean(message.toolTrace && message.toolTrace.length > 0)
);
