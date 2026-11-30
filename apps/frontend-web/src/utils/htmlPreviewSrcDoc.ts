/**
 * The srcDoc for the HTML preview (TextEditor's HTML pane).
 *
 * The pane runs the document's scripts, in a sandbox without
 * `allow-same-origin`. The files it refers to are fetched out here with the
 * reader's session and embedded as `data:` URLs (inlineHtmlAssets.ts), so the
 * bytes of the reader's files are inside a frame the document's author
 * scripts. This CSP keeps the frame from sending them anywhere: no fetch / XHR
 * / WebSocket / beacon, no images or media from the network, no form posts.
 * `data:` and `blob:` stay open because that is where everything embedded
 * lives (PA-38).
 *
 * What a CSP cannot stop is the frame navigating itself, or a popup the reader
 * clicks. That is why the server also refuses to resolve a reference to a file
 * the document's owner could not read (files/download.rs `get_file_relative_content`).
 */
const PREVIEW_CSP = [
    "default-src 'none'",
    // Scripts run for fidelity: inline, the inlined `<script src>` (data:),
    // and whatever the page builds at runtime.
    "script-src 'unsafe-inline' 'unsafe-eval' data: blob:",
    "style-src 'unsafe-inline' data: blob:",
    'img-src data: blob:',
    'media-src data: blob:',
    'font-src data: blob:',
    'object-src data: blob:',
    'frame-src data: blob:',
    'worker-src data: blob:',
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
].join('; ');

const PREVIEW_CSP_META = `<meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}">`;

/**
 * A doctype, possibly after whitespace and comments, at the very start. Only
 * ever copied to the front (below), so reading a comment wrongly costs
 * nothing.
 */
const LEADING_DOCTYPE = /^(?:\s|<!--[\s\S]*?-->)*(<!doctype[^>]*>)/i;

/**
 * `html` with `meta` as the first thing the parser sees.
 *
 * Always at the very front. A policy only covers what is parsed after it, and
 * only from inside the head. Finding a place inside the document meant reading
 * it as the browser does, and it did not: a leading comment as a regex reads
 * it (`<!--` to the first `-->`) is not one when it is `<!-->`, `<!--->` or
 * ends at `--!>`, so an element "inside" it came first, closed the head, and
 * the meta landed in the body, ignored (security-review-fixes-2026-10-07.md SC-66;
 * before that, a `<head` in a comment did the same, SR-77).
 *
 * A leading doctype is copied in front of the meta, so a document written into
 * a page (the frame of a document with scripts) keeps its mode; its own doctype then comes
 * later and the parser drops it. (A srcdoc has no quirks mode either way.)
 */
export function withLeadingMeta(html: string, meta: string): string {
    const doctype = LEADING_DOCTYPE.exec(html)?.[1] ?? '';
    return doctype + meta + html;
}

/** `html` with the preview CSP as the first thing the parser sees. */
export function withPreviewCsp(html: string): string {
    return withLeadingMeta(html, PREVIEW_CSP_META);
}
