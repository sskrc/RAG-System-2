// Sibling-file lookup shared by viewers that resolve external references
// (textures, includes, symbol libraries).
//
// The two listing endpoints return different shapes:
//   /api/fs/metadata/:ino/children  -> [{ id, name, kind: 'File'|'Directory', file_uuid }]
//   share .../content?uuid=<dir>    -> [{ name, is_dir, file_uuid }]
// Viewers kept re-implementing the normalization (and several only handled the
// authenticated shape, so share links silently lost every texture).

import { api, apiFetchOptional } from '../../../../lib/api';

export interface SiblingEntry {
    name: string;
    fileUuid: string;
    isDir: boolean;
    /** Inode id — only present on the authenticated listing. */
    ino?: number;
}

export const normalizeChildrenListing = (data: unknown): SiblingEntry[] => {
    if (!Array.isArray(data)) return [];
    const out: SiblingEntry[] = [];
    for (const raw of data) {
        if (!raw || typeof raw !== 'object') continue;
        const entry = raw as Record<string, any>;
        const name = entry.name;
        if (typeof name !== 'string' || !name) continue;
        const isDir = typeof entry.is_dir === 'boolean'
            ? entry.is_dir
            : entry.kind === 'Directory';
        out.push({
            name,
            fileUuid: typeof entry.file_uuid === 'string' ? entry.file_uuid : '',
            isDir,
            ino: typeof entry.id === 'number' ? entry.id : undefined,
        });
    }
    return out;
};

/**
 * Fetch a directory listing and index its files by lower-cased name.
 * Best-effort: a failure yields an empty index rather than throwing, because
 * every caller treats missing siblings as "render without the extra asset".
 */
export const fetchSiblingIndex = async (
    url: string | null,
    init?: RequestInit
): Promise<Map<string, string>> => {
    const byName = new Map<string, string>();
    if (!url) return byName;
    try {
        const res = await apiFetchOptional(url, init);
        if (!res) return byName;
        for (const entry of normalizeChildrenListing(await res.json())) {
            if (entry.isDir || !entry.fileUuid) continue;
            byName.set(entry.name.toLowerCase(), entry.fileUuid);
        }
    } catch {
        // Best-effort only.
    }
    return byName;
};

/**
 * Normalize a reference found inside a model/scene file into a lookup key set:
 * the decoded relative path and its basename, both lower-cased.
 */
export const referenceCandidates = (reference: string): string[] => {
    const clean = (reference || '')
        .replace(/^['"]|['"]$/g, '')
        .replace(/\\/g, '/')
        .split('#')[0]
        .split('?')[0]
        .trim();
    if (!clean) return [];
    const decoded = (() => {
        try { return decodeURIComponent(clean); } catch { return clean; }
    })();
    const base = decoded.split('/').pop() || decoded;
    return Array.from(new Set([decoded.toLowerCase(), base.toLowerCase()]));
};

/** True once a reference has been rewritten to a URL this app can fetch. */
export const isResolvedAssetUrl = (url: string) =>
    // A prefix test, not a URL being built: this asks whether a reference has
    // already been resolved against either API.
    // eslint-disable-next-line no-restricted-syntax
    url.startsWith(api.fs('files/')) || url.startsWith(api.public('shares/'));
