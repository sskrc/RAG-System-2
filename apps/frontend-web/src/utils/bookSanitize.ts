import createDOMPurify, { type Config, type DOMPurify as Purifier } from 'dompurify';

/**
 * E-book sections (MOBI / AZW3 / FB2, and EPUB content under another name)
 * are author HTML. foliate-js renders each one from a same-origin blob: URL in
 * an iframe sandboxed with `allow-same-origin allow-scripts` -- a combination
 * under which the sandbox does nothing -- and passes the markup through
 * untouched. So every section is cleaned here before the reader sees it: no
 * script, no event handlers, no javascript: URLs, no nested browsing contexts.
 *
 * What a book legitimately needs survives: its stylesheets (`<link
 * rel=stylesheet>` and `<style>`), and the blob: URLs foliate rewrote its
 * images and CSS to.
 */

// Same shape as DOMPurify's default, plus blob: (every resource foliate
// resolves out of the book lives at one).
const ALLOWED_URI = /^(?:(?:https?|mailto|tel|blob):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i;

let purifier: Purifier | null = null;

const bookPurifier = (): Purifier => {
    if (purifier) return purifier;
    // Its own instance, so the hook below does not apply to other callers.
    const instance = createDOMPurify(window);
    instance.addHook('uponSanitizeElement', (node, data) => {
        if (data.tagName !== 'link') return;
        const rel = (node as Element).getAttribute('rel')?.toLowerCase().split(/\s+/) ?? [];
        if (!rel.includes('stylesheet')) node.parentNode?.removeChild(node);
    });
    purifier = instance;
    return instance;
};

const isXmlType = (mediaType: string) => /(^|\/|\+)xml\b/i.test(mediaType) || /xhtml/i.test(mediaType);

const PURIFY_OPTIONS: Config = {
    IN_PLACE: true,
    // The root and head survive (the section is a whole document); links are
    // narrowed to stylesheets by the hook above.
    ADD_TAGS: ['html', 'head', 'body', 'title', 'link'],
    ADD_ATTR: ['rel', 'epub:type'],
    FORBID_TAGS: ['iframe', 'frame', 'frameset', 'object', 'embed', 'base', 'meta', 'portal'],
    ALLOWED_URI_REGEXP: ALLOWED_URI,
};

/**
 * The cleaned section and the media type to serve it as. The document is
 * parsed the way foliate would parse it and cleaned in place: DOMPurify's own
 * whole-document mode re-wraps XHTML input inside a new <body>, which breaks
 * every section. A section that is not well-formed XML is cleaned and served
 * as HTML instead, which is how a browser would have shown it anyway.
 */
export function sanitizeBookSection(markup: string, mediaType: string): { markup: string; mediaType: string } {
    if (isXmlType(mediaType)) {
        const doc = new DOMParser().parseFromString(markup, 'application/xhtml+xml');
        if (!doc.querySelector('parsererror')) {
            bookPurifier().sanitize(doc.documentElement, { ...PURIFY_OPTIONS, PARSER_MEDIA_TYPE: 'application/xhtml+xml' });
            return { markup: new XMLSerializer().serializeToString(doc), mediaType: 'application/xhtml+xml' };
        }
    }
    const doc = new DOMParser().parseFromString(markup, 'text/html');
    bookPurifier().sanitize(doc.documentElement, { ...PURIFY_OPTIONS, PARSER_MEDIA_TYPE: 'text/html' });
    return { markup: `<!DOCTYPE html>\n${doc.documentElement.outerHTML}`, mediaType: 'text/html' };
}

/**
 * A section already parsed as HTML, cleaned in place by the same rules: the
 * EPUB viewer builds each chapter from such a document (EpubPreview.tsx). Its
 * own cleaning removed only scripts, frames, plugins and handlers, and kept
 * `<meta http-equiv="refresh">`, `<base>` and framesets: the chapter frame runs
 * the link bridge, so it allows scripts, and with that the browser honours a
 * refresh, which took the frame to the book author's page
 * (security-review-2026-10-07.md SC-68).
 */
export function sanitizeBookDocument(doc: Document): void {
    bookPurifier().sanitize(doc.documentElement, { ...PURIFY_OPTIONS, PARSER_MEDIA_TYPE: 'text/html' });
}

interface LoadableSection {
    load?: () => Promise<string> | string;
    unload?: () => void;
}

/**
 * Wraps each section's `load()` so the URL foliate navigates its iframe to
 * points at the cleaned copy. The cleaned blob is revoked with the section.
 */
export function sanitizeBookSections(book: { sections?: LoadableSection[] }): void {
    for (const section of book.sections ?? []) {
        const originalLoad = section.load?.bind(section);
        if (!originalLoad) continue;
        const originalUnload = section.unload?.bind(section);
        let cleanUrl: string | null = null;
        section.load = async () => {
            const src = await originalLoad();
            if (!src) return src;
            // eslint-disable-next-line no-restricted-globals -- a blob: URL foliate created in this page, not an API request
            const res = await fetch(src);
            const mediaType = (res.headers.get('content-type') || 'application/xhtml+xml').split(';')[0];
            const markup = await res.text();
            const clean = sanitizeBookSection(markup, mediaType);
            if (cleanUrl) URL.revokeObjectURL(cleanUrl);
            cleanUrl = URL.createObjectURL(new Blob([clean.markup], { type: clean.mediaType }));
            return cleanUrl;
        };
        section.unload = () => {
            if (cleanUrl) {
                URL.revokeObjectURL(cleanUrl);
                cleanUrl = null;
            }
            originalUnload?.();
        };
    }
}
