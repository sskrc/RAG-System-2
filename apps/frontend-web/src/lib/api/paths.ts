/**
 * Links that are not API calls: where a published page is served. The API's
 * routes are the table in routes.ts (architecture-review-api-routes-2026-10-18.md).
 */

/**
 * Where a published page is served: the link a visitor opens, not an API
 * call. The slug is encoded here and in `routes.page`: links and the DELETE
 * path used to splice it in raw, so a slug with `#` or `?` opened nothing and
 * unpublished a different page (PA-259). New slugs are limited to
 * `[A-Za-z0-9._-]`; the encoding covers the ones made before that.
 */
export const publishedPagePath = (slug: string) => `/pages/${encodeURIComponent(slug)}`;
export const publishedPageUrl = (slug: string, origin = window.location.origin) =>
    `${origin}${publishedPagePath(slug)}`;

/** Slugs the server accepts for a new page (api/pages.rs). */
export const isValidPageSlug = (slug: string) =>
    /^[A-Za-z0-9._-]{1,128}$/.test(slug) && slug !== '.' && slug !== '..';
