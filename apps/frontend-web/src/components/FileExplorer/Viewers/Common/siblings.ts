// Sibling-file lookup shared by viewers that resolve external references
// (textures, includes, symbol libraries).
//
// The two listing endpoints return different shapes:
//   /api/fs/metadata/:ino/children  -> [{ id, name, kind: 'File'|'Directory', file_uuid }]
//   share .../content?uuid=<dir>    -> [{ name, is_dir, file_uuid }]
// Viewers kept re-implementing the normalization (and several only handled the
// authenticated shape, so share links silently lost every texture).

import { api, apiFetchOptional } from '../../../../lib/api';
import { buildRelativeAssetUrl } from './fileUrls';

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
 * Handed to a three.js loader as its resource path, so that the URL the
 * `LoadingManager` sees is `rag-asset:/tex/body.png` - the reference as written,
 * with a prefix we put there ourselves. Without it the loader concatenates the
 * model's own URL and the reference has to be recovered by string-stripping,
 * which is what MMDPreview used to do.
 */
export const ASSET_REFERENCE_BASE = 'rag-asset:/';

/**
 * The base to hand a loader that is about to read a *nested* file: the
 * references inside `mats/model.mtl` are relative to `mats/`, not to the model
 * that named it. Prefixing the sentinel with that folder makes the reference
 * arrive as `rag-asset:/mats/../textures/body.png`, which normalizes back to
 * `textures/body.png` - still relative to the file the resolver is based on.
 */
export const referenceDirectoryBase = (reference: string) => {
    const directory = (reference || '')
        .replace(/\\/g, '/')
        .split('/')
        .slice(0, -1)
        .join('/');
    return directory ? `${ASSET_REFERENCE_BASE}${directory}/` : ASSET_REFERENCE_BASE;
};

/**
 * A reference as written inside a document (`tex\body.png`, `"./maps/a.jpg?v=2"`,
 * `rag-asset:/../tex/x.png`) reduced to a clean relative path, or `null` when
 * there is nothing for us to resolve (empty, already a URL, external).
 *
 * `.` and `..` are collapsed here so the server walks the shortest path; a
 * leading `..` is kept, because a reference really can point outside its own
 * folder and the server allows that (permission-checked at every step).
 */
export const normalizeAssetReference = (reference: string): string | null => {
    let raw = (reference || '').trim().replace(/^['"]|['"]$/g, '').trim();
    if (!raw) return null;
    // Our own sentinel: whatever follows is a reference as written, so the
    // external-URL tests below do not apply to its shape. A loader that
    // concatenates `rag-asset:/` with a root-absolute `/images/a.png` produces
    // `rag-asset://images/a.png`, which is a path and not a protocol-relative URL.
    const fromSentinel = raw.startsWith(ASSET_REFERENCE_BASE);
    if (fromSentinel) raw = raw.slice(ASSET_REFERENCE_BASE.length);
    // `data:` and `blob:` are already the bytes; the rest belongs to someone else.
    if (/^(data|blob|https?|file|about|javascript|mailto):/i.test(raw)) return null;
    if (!fromSentinel && raw.startsWith('//')) return null;
    if (isResolvedAssetUrl(raw)) return null;

    raw = raw.split('#')[0].split('?')[0].replace(/\\/g, '/');
    try {
        raw = decodeURIComponent(raw);
    } catch {
        // A stray `%` is not an encoding; use the reference as written.
    }
    // A root-absolute reference means the site root to its author, and a
    // preview has no site. The folder holding the file is the only base that
    // makes sense here, so it is treated as relative to that.
    raw = raw.replace(/^\/+/, '');

    const parts: string[] = [];
    for (const segment of raw.split('/')) {
        if (!segment || segment === '.') continue;
        if (segment === '..') {
            if (parts.length && parts[parts.length - 1] !== '..') parts.pop();
            else parts.push('..');
            continue;
        }
        parts.push(segment);
    }
    const normalized = parts.join('/');
    return normalized || null;
};

export interface AssetResolverOptions {
    /** The document the references were found in. */
    baseFileUuid?: string;
    shareToken?: string;
    /**
     * Give a reference a better path before it is resolved, for the formats
     * whose loader drops the folder the file itself records - an FBX's
     * `RelativeFilename` is cut down to a basename by three.js
     * (`fbxTextureRefs.ts`). Returning `null` keeps the reference as written.
     */
    remapReference?: (relativePath: string) => string | null;
}

/**
 * The one way a viewer turns a reference into a fetchable URL.
 *
 * Returns the input untouched when there is nothing to resolve, because this
 * runs as a three.js `setURLModifier` - it also sees the model's own URL, and
 * every `data:`/`blob:`/external URL the loader builds.
 */
/**
 * A reference this app may hand to a loader as-is: the bytes themselves
 * (`data:` / `blob:`) or a URL already resolved against one of our endpoints.
 * Everything else that `normalizeAssetReference` rejected -- `http(s):`,
 * protocol-relative `//host`, `file:` -- is an off-origin fetch a preview must
 * not make on the user's behalf (a closed network still reaches out, and it is
 * a data-exfiltration channel), so it is blocked rather than passed through.
 */
const isUsableAsIs = (reference: string): boolean => {
    const raw = reference.trim();
    return /^(data|blob):/i.test(raw) || isResolvedAssetUrl(raw);
};

// A syntactically valid URL that resolves to nothing, so a blocked reference
// fails to load instead of reaching its author's server.
const BLOCKED_ASSET_URL = 'data:,';

export const createAssetResolver = ({
    baseFileUuid,
    shareToken,
    remapReference,
}: AssetResolverOptions) => (requested: string): string => {
    const relative = normalizeAssetReference(requested);
    if (!relative) return isUsableAsIs(requested) ? requested : BLOCKED_ASSET_URL;
    // No file to resolve against: nothing is fetchable, so nothing is handed
    // back as written (SE-8 in security-review-2026-10-12.md). `requested` is
    // the raw spelling, and `/\host` or `\\host` normalizes to a path
    // here while the browser reads the same string as another host.
    if (!baseFileUuid) return BLOCKED_ASSET_URL;
    const remapped = remapReference?.(relative);
    const target = (remapped && normalizeAssetReference(remapped)) || relative;
    return buildRelativeAssetUrl(baseFileUuid, target, shareToken);
};

/** True once a reference has been rewritten to a URL this app can fetch. */
export const isResolvedAssetUrl = (url: string) =>
    // A prefix test, not a URL being built: this asks whether a reference has
    // already been resolved against either API.
    url.startsWith(api.fsBase('files/')) || url.startsWith(api.publicBase('shares/'));
