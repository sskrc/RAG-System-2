import type { Inode } from '../../types';
import { api, apiClient } from '../../lib/api';
import type { Message, PresentedFileItem, SourceItem } from './chatTypes';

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
    content_hash: null,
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

export const messageHasTimelineThinking = (message: Message) => (
    (message.toolTrace || []).some((trace) => trace.type === 'thinking' && Boolean((trace.content || '').trim()))
);

export const messageHasTimelineActivity = (message: Message) => (
    Boolean(message.content.trim())
    || Boolean((message.thinking || '').trim())
    || Boolean(message.toolTrace && message.toolTrace.length > 0)
);
