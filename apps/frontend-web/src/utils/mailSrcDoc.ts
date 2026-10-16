import { withLeadingMeta } from './htmlPreviewSrcDoc';

/**
 * The srcDoc for an e-mail body iframe (.eml / .msg).
 *
 * The bodies render in a `sandbox=""` iframe, so scripts already cannot run;
 * the script/handler stripping here is defence in depth. What this adds is a
 * Content-Security-Policy `<meta>` that stops the body from reaching the
 * network on its own: an HTML mail otherwise loads `<img src="http://...">`
 * tracking pixels, remote stylesheets and web fonts the moment it is shown.
 * `data:` and `blob:` stay allowed so inlined and cid:-rewritten parts show.
 *
 * With `allowRemote`, `img-src`/`media-src` also permit https:, for a
 * "load remote images" affordance the caller gates behind a click.
 */
export function buildMailSrcDoc(bodyHtml: string, options: { allowRemote?: boolean } = {}): string {
    const clean = bodyHtml
        .replace(/<script[\s\S]*?<\/script>/gi, '')
        .replace(/\son\w+="[^"]*"/gi, '')
        .replace(/\son\w+='[^']*'/gi, '');

    const img = options.allowRemote ? "img-src data: blob: https:" : "img-src data: blob:";
    const media = options.allowRemote ? "media-src data: blob: https:" : "media-src data: blob:";
    const csp = [
        "default-src 'none'",
        img,
        media,
        // Inline CSS is how mail is styled; remote stylesheets and fonts are not
        // fetched (no https: here even with allowRemote).
        "style-src 'unsafe-inline' data:",
        "font-src data:",
    ].join('; ');

    const meta = `<meta http-equiv="Content-Security-Policy" content="${csp}">`;
    // First in the document, before anything that could fetch: it used to go
    // after the first `<head`, which let an image placed before it load, and a
    // `<head` in a comment put it in the body (security-review-fixes-2026-10-06.md SR-77).
    // A bare fragment still gets a standards-mode shell around it.
    return /<(?:!doctype|html|head|body)[\s>]/i.test(clean)
        ? withLeadingMeta(clean, meta)
        : `<!DOCTYPE html><html><head>${meta}</head><body>${clean}</body></html>`;
}
