import { withLeadingMeta } from './htmlPreviewSrcDoc';

/**
 * The policy for a file's own document shown in a frame (AsciiDoc, an archived
 * web page, a notebook's HTML output, an e-book chapter): nothing from the
 * network. What the viewer embedded - `data:` and `blob:` URLs - still shows.
 *
 * A preview does not fetch off-origin on the reader's behalf (siblings.ts):
 * markdown images and e-mail already held to that, and these frames did not,
 * so a file could tell its author who opened it, when and from where, by
 * naming an image on their server (security-review-fixes-2026-10-07.md SC-67).
 * `sandbox` does not stop images or stylesheets, and the app's policy, which
 * a srcdoc inherits, only governs scripts.
 */
export function offlineDocumentPolicy(scriptSrc?: string): string {
    return [
        "default-src 'none'",
        scriptSrc ? `script-src ${scriptSrc}` : null,
        "style-src 'unsafe-inline' data: blob:",
        'img-src data: blob:',
        'media-src data: blob:',
        'font-src data: blob:',
        'frame-src data: blob:',
        "form-action 'none'",
        "base-uri 'none'",
    ]
        .filter(Boolean)
        .join('; ');
}

/**
 * `html` with the offline policy as the first thing the parser sees.
 * `scriptSrc` is the one script a frame that runs one is let load.
 */
export function withOfflinePolicy(html: string, scriptSrc?: string): string {
    const meta = `<meta http-equiv="Content-Security-Policy" content="${offlineDocumentPolicy(scriptSrc)}">`;
    return withLeadingMeta(html, meta);
}
