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
 * the document's owner could not read (files.rs `get_file_relative_content`).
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

/** A doctype, possibly after whitespace and comments, at the very start. */
const LEADING_DOCTYPE = /^(?:\s|<!--[\s\S]*?-->)*<!doctype[^>]*>/i;

/**
 * `html` with the preview CSP as the first thing the parser sees.
 *
 * Not after the document's `<head>`, the way the mail preview does it: a
 * policy only covers what is parsed after it, and a document that opens with
 * `<html><script>…</script><head>` would run that script first. Right after a
 * leading doctype, because anything before the doctype puts the page in quirks
 * mode.
 */
export function withPreviewCsp(html: string): string {
    const doctype = LEADING_DOCTYPE.exec(html);
    if (!doctype) return PREVIEW_CSP_META + html;
    const end = doctype[0].length;
    return html.slice(0, end) + PREVIEW_CSP_META + html.slice(end);
}
