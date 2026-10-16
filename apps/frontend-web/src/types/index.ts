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
    /** How many times the content was written: moves with every write, a rewrite that keeps the date included. */
    content_version?: number;
    mtime: string;
    file_uuid: string;
    acl: Acl;
    owner_uid: number;
    owner_gid: number;
    mode: number;
    mime?: string | null;
    mime_type?: string | null;
    thumbnail_url?: string | null;
    content_url?: string | null;
    preview_url?: string | null;
}
