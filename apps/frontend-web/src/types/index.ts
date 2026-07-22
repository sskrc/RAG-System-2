export interface Acl {
    entries: Record<string, string[]>;
    inherit: boolean;
    inherit_owner: boolean;
}

export interface Inode {
    id: number;
    parent_id: number;
    name: string;
    kind: 'File' | 'Directory' | string;
    size: number;
    mtime: string;
    file_uuid: string | null;
    content_hash: string | null;
    acl: Acl;
    owner_uid: number;
    owner_gid: number;
    mode: number;
    storage_mode?: 'Object' | 'FileSystem' | 'GoogleDrive';
    mime?: string | null;
    mime_type?: string | null;
    thumbnail_url?: string | null;
    content_url?: string | null;
    preview_url?: string | null;
}
