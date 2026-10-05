// Inlining the files an HTML document refers to, so a preview of it can show
// them.
//
// The HTML pane renders with `srcDoc` in a sandbox without
// `allow-same-origin`: an opaque origin with no cookies and no base URL. A
// relative `<img src="logo.png">` therefore has nothing to resolve against, and
// rewriting it to `/api/fs/...` would not help either - the frame cannot send
// the session cookie. So the parent fetches each referenced file with its own
// session and embeds it as a `data:` URL, exactly as X3dPreview does for
// textures.
//
// The rewrite is done on the string rather than through `DOMParser`: parsing and
// re-serializing an untrusted document changes things nobody asked to change
// (the doctype, entities, unclosed tags the author relied on), and a string pass
// keeps everything it does not touch byte for byte. It also makes this module
// testable without a DOM.

import { normalizeAssetReference } from './siblings';

/** Elements whose attributes name a file. `a[href]` is deliberately absent. */
const REFERENCING_TAGS = 'img|source|script|link|video|audio|track|embed|object|input';
const TAG_PATTERN = new RegExp(`<(${REFERENCING_TAGS})\\b([^>]*)>`, 'gi');
const ATTRIBUTE_PATTERN = /\b(src|srcset|href|poster|data)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
const STYLE_ELEMENT_PATTERN = /(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi;
const STYLE_ATTRIBUTE_PATTERN = /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
const CSS_URL_PATTERN = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"]*))\s*\)/gi;

/** A `<link>` only names a file we can use for these relations. */
const USABLE_LINK_RELS = /\b(stylesheet|icon|shortcut icon|apple-touch-icon|preload|manifest)\b/i;

const attributeApplies = (tag: string, attribute: string, tagBody: string) => {
    const lowerTag = tag.toLowerCase();
    const lowerAttribute = attribute.toLowerCase();
    if (lowerAttribute === 'href') {
        // Only on <link>, and only where the relation names something to load.
        if (lowerTag !== 'link') return false;
        const rel = /\brel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i.exec(tagBody);
        const value = rel ? (rel[1] ?? rel[2] ?? rel[3] ?? '') : '';
        return USABLE_LINK_RELS.test(value);
    }
    if (lowerAttribute === 'data') return lowerTag === 'object';
    if (lowerAttribute === 'poster') return lowerTag === 'video';
    if (lowerAttribute === 'srcset') return lowerTag === 'img' || lowerTag === 'source';
    return true;
};

/** `srcset` is a comma-separated list of `url descriptor?` pairs. */
const mapSrcset = (value: string, map: (reference: string) => string) =>
    value
        .split(',')
        .map((candidate) => {
            const trimmed = candidate.trim();
            if (!trimmed) return candidate;
            const [url, ...descriptors] = trimmed.split(/\s+/);
            return [map(url), ...descriptors].join(' ');
        })
        .join(', ');

const mapCssUrls = (css: string, map: (reference: string) => string) =>
    css.replace(CSS_URL_PATTERN, (match, dq, sq, bare) => {
        const raw = dq ?? sq ?? bare ?? '';
        if (!raw.trim()) return match;
        const quote = dq !== undefined ? '"' : sq !== undefined ? "'" : '';
        return `url(${quote}${map(raw.trim())}${quote})`;
    });

/**
 * Rewrite every file reference in `html` through `map`. Returning the input
 * unchanged leaves that reference alone.
 */
export const rewriteHtmlReferences = (
    html: string,
    map: (reference: string) => string
): string => {
    const withTags = html.replace(TAG_PATTERN, (_tagMatch, tag: string, tagBody: string) => {
        const rewrittenBody = tagBody.replace(
            ATTRIBUTE_PATTERN,
            (attributeMatch, attribute: string, dq?: string, sq?: string, bare?: string) => {
                if (!attributeApplies(tag, attribute, tagBody)) return attributeMatch;
                const raw = dq ?? sq ?? bare ?? '';
                if (!raw.trim()) return attributeMatch;
                const quote = dq !== undefined ? '"' : sq !== undefined ? "'" : '';
                const replaced = attribute.toLowerCase() === 'srcset'
                    ? mapSrcset(raw, map)
                    : map(raw.trim());
                return `${attribute}=${quote}${replaced}${quote}`;
            }
        );
        return `<${tag}${rewrittenBody}>`;
    });

    const withStyleElements = withTags.replace(
        STYLE_ELEMENT_PATTERN,
        (_match, open: string, css: string, close: string) => `${open}${mapCssUrls(css, map)}${close}`
    );

    return withStyleElements.replace(STYLE_ATTRIBUTE_PATTERN, (match, dq?: string, sq?: string) => {
        const raw = dq ?? sq ?? '';
        if (!raw.includes('url(')) return match;
        const quote = dq !== undefined ? '"' : "'";
        return `style=${quote}${mapCssUrls(raw, map)}${quote}`;
    });
};

/** Every distinct reference the document makes, in the order it makes them. */
export const collectHtmlReferences = (html: string): string[] => {
    const found: string[] = [];
    const seen = new Set<string>();
    rewriteHtmlReferences(html, (reference) => {
        if (!seen.has(reference)) {
            seen.add(reference);
            found.push(reference);
        }
        return reference;
    });
    return found;
};

/** A reference relative to the file that contained it (`css/site.css` + `../img/a.png`). */
export const joinRelativeReference = (containerReference: string, reference: string) => {
    if (/^[a-z][a-z0-9+.-]*:/i.test(reference) || reference.startsWith('/')) return reference;
    const directory = containerReference.replace(/\\/g, '/').split('/').slice(0, -1).join('/');
    return directory ? `${directory}/${reference}` : reference;
};

export interface InlinedAsset {
    /** `data:` URL for the bytes. */
    dataUrl: string;
    bytes: number;
    /** Text, for the file types whose own references have to be followed. */
    text?: string;
    contentType?: string;
}

export interface InlineHtmlAssetsOptions {
    html: string;
    /** A reference as written -> a URL this app can fetch, or the input when it cannot. */
    resolveUrl: (reference: string) => string;
    /**
     * Fetch one resolved URL. `null` when it is not there, or when it is
     * larger than `maxBytes` - which the fetcher should find out before it
     * downloads the body (`readBodyUpTo`), not after (PA-189).
     */
    fetchAsset: (url: string, wantText: boolean, maxBytes: number) => Promise<InlinedAsset | null>;
    /** Cap on the embedded total; the document itself is not counted. */
    maxTotalBytes?: number;
    maxAssets?: number;
}

const DEFAULT_MAX_TOTAL_BYTES = 20 * 1024 * 1024;
const DEFAULT_MAX_ASSETS = 200;

const looksLikeStylesheet = (reference: string, contentType?: string) =>
    /\.css(\?|#|$)/i.test(reference) || (contentType || '').includes('text/css');

const looksLikeScript = (reference: string) => /\.(m?js|cjs)(\?|#|$)/i.test(reference);

/**
 * The same `data:` URL with another media type. The app serves a user's
 * scripts as text so its own origin never runs them (PA-193); in the preview
 * they are scripts again, and a module script refuses any other type.
 */
export const withDataUrlType = (dataUrl: string, mediaType: string) =>
    dataUrl.replace(/^data:[^;,]*/i, `data:${mediaType}`);

/**
 * `html` with every reference it makes replaced by a `data:` URL, as far as the
 * budget allows. References that cannot be resolved or fetched are left as
 * written, so a document that already uses absolute URLs is untouched.
 */
export const inlineHtmlAssets = async ({
    html,
    resolveUrl,
    fetchAsset,
    maxTotalBytes = DEFAULT_MAX_TOTAL_BYTES,
    maxAssets = DEFAULT_MAX_ASSETS,
}: InlineHtmlAssetsOptions): Promise<string> => {
    const replacements = new Map<string, string>();
    // Keyed by resolved URL, so the same file named from two places - a
    // stylesheet's `url(bg.png)` and an inline `style="url(css/bg.png)"` - is
    // fetched and counted once.
    const loaded = new Map<string, InlinedAsset | null>();
    let remainingBytes = maxTotalBytes;
    let remainingAssets = maxAssets;

    const load = async (reference: string, wantText: boolean): Promise<InlinedAsset | null> => {
        if (!normalizeAssetReference(reference)) return null;
        const url = resolveUrl(reference);
        if (url === reference) return null;
        if (loaded.has(url)) return loaded.get(url) ?? null;
        if (remainingAssets <= 0) return null;
        remainingAssets -= 1;
        const asset = remainingBytes > 0 ? await fetchAsset(url, wantText, remainingBytes) : null;
        const usable = asset && asset.bytes <= remainingBytes ? asset : null;
        if (usable) remainingBytes -= usable.bytes;
        loaded.set(url, usable);
        return usable;
    };

    for (const reference of collectHtmlReferences(html)) {
        const asset = await load(reference, looksLikeStylesheet(reference));
        if (!asset) continue;

        // A stylesheet names files of its own, relative to where *it* lives.
        if (asset.text !== undefined && looksLikeStylesheet(reference, asset.contentType)) {
            const nested = new Map<string, string>();
            for (const inner of collectCssReferences(asset.text)) {
                const innerAsset = await load(joinRelativeReference(reference, inner), false);
                if (innerAsset) nested.set(inner, innerAsset.dataUrl);
            }
            const rewritten = mapCssUrls(asset.text, (inner) => nested.get(inner) ?? inner);
            replacements.set(
                reference,
                `data:text/css;charset=utf-8;base64,${base64OfText(rewritten)}`
            );
            continue;
        }

        replacements.set(
            reference,
            looksLikeScript(reference) ? withDataUrlType(asset.dataUrl, 'text/javascript') : asset.dataUrl
        );
    }

    return rewriteHtmlReferences(html, (reference) => replacements.get(reference) ?? reference);
};

/** Every distinct `url()` in a stylesheet. */
export const collectCssReferences = (css: string): string[] => {
    const found: string[] = [];
    const seen = new Set<string>();
    mapCssUrls(css, (reference) => {
        if (!seen.has(reference)) {
            seen.add(reference);
            found.push(reference);
        }
        return reference;
    });
    return found;
};

/** UTF-8 safe, because `btoa` alone rejects anything above U+00FF. */
export const base64OfText = (text: string) => {
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
};

/**
 * The body of `response` as a Blob, or `null` as soon as it is known to exceed
 * `maxBytes`: from `Content-Length` before anything is read, and while reading
 * when the length is not declared (a compressed response). A 1 GB video named
 * by an HTML file is refused after its headers, not after it has been
 * downloaded and turned into a 1.3 GB `data:` URL (PA-189).
 */
export const readBodyUpTo = async (response: Response, maxBytes: number): Promise<Blob | null> => {
    const type = response.headers.get('content-type') || '';
    const declared = Number(response.headers.get('content-length'));
    if (response.headers.has('content-length') && Number.isFinite(declared) && declared > maxBytes) {
        await response.body?.cancel().catch(() => {});
        return null;
    }
    if (!response.body) {
        const blob = await response.blob();
        return blob.size > maxBytes ? null : blob;
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
            await reader.cancel().catch(() => {});
            return null;
        }
        chunks.push(value);
    }
    return new Blob(chunks as BlobPart[], { type });
};
