import createDOMPurify, { type Config, type DOMPurify as Purifier } from 'dompurify';
import { offlineDocumentPolicy, withOfflinePolicy } from './offlineSrcDoc';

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

const XHTML_NS = 'http://www.w3.org/1999/xhtml';

/**
 * The offline policy (offlineSrcDoc.ts) as the first element of an XHTML
 * section's head, so nothing the section names is fetched from the network:
 * a `<link>`, a `url()` or `@import` in a style, a font, an image. The
 * sanitizer does not look inside styles, and the frame the section opens in
 * is the app's own origin with scripts allowed, so the app's policy (scripts
 * only) is all it would otherwise inherit (SD-80). A string cannot be put in
 * front of XML - the declaration has to come first and `<meta>` is not
 * well-formed XML anyway - so the element goes in the tree.
 *
 * A section whose root is not `<html>` (a bare `<svg>` cover) is wrapped in an
 * HTML document that has one, because there is no head to put a policy in.
 * Returns the markup and the media type it is to be served as.
 */
const withPolicyInXhtml = (doc: Document): { markup: string; mediaType: string } => {
    const root = doc.documentElement;
    const serializer = new XMLSerializer();
    if (root.namespaceURI !== XHTML_NS || root.localName !== 'html') {
        const wrapped = withOfflinePolicy(`<!DOCTYPE html>\n<html><head></head><body>${serializer.serializeToString(root)}</body></html>`);
        return { markup: wrapped, mediaType: 'text/html' };
    }
    let head = Array.from(root.children).find((child) => child.namespaceURI === XHTML_NS && child.localName === 'head');
    if (!head) {
        head = doc.createElementNS(XHTML_NS, 'head');
    }
    // The head goes first among the root's children. A body, a stylesheet link
    // or an image written ahead of it would otherwise be parsed, and its fetch
    // started, before the meta below is in the tree (SE-48). The order of head
    // and body does not matter to how the section is drawn.
    root.insertBefore(head, root.firstChild);
    // The root's own start tag is read before anything the meta could govern, so
    // a `style` on it (`background: url(...)`) cannot be held to the policy.
    root.removeAttribute('style');
    const meta = doc.createElementNS(XHTML_NS, 'meta');
    meta.setAttribute('http-equiv', 'Content-Security-Policy');
    meta.setAttribute('content', offlineDocumentPolicy());
    head.insertBefore(meta, head.firstChild);
    // The sanitizer cleaned the root and nothing beside it, and the whole
    // document is written out below. What sits next to the root is a processing
    // instruction (or a comment) the book put there, and an `xml-stylesheet`
    // one ahead of the root is read before the meta above: the browser fetches
    // the stylesheet and swaps the section for the transform's result, which no
    // sanitizer saw (SE-44). Only the doctype and the root go out.
    for (const node of Array.from(doc.childNodes)) {
        if (node !== root && node.nodeType !== Node.DOCUMENT_TYPE_NODE) doc.removeChild(node);
    }
    return { markup: serializer.serializeToString(doc), mediaType: 'application/xhtml+xml' };
};

/**
 * Cleans an XML section in place. DOMPurify refuses to clean in place a root
 * whose name is not one it keeps ("root node is forbidden"): a root with a
 * namespace prefix (`<h:html xmlns:h="...">`) is one, and so is any element
 * that is not HTML or SVG. It refuses before it changes anything, so the
 * document is thrown away and the section is cleaned as HTML instead, as a
 * section that is not well-formed is; the reader shows the book rather than
 * stopping on the chapter.
 */
const cleanedInPlace = (doc: Document): boolean => {
    try {
        bookPurifier().sanitize(doc.documentElement, { ...PURIFY_OPTIONS, PARSER_MEDIA_TYPE: 'application/xhtml+xml' });
        return true;
    } catch {
        return false;
    }
};

/**
 * The cleaned section and the media type to serve it as. The document is
 * parsed the way foliate would parse it and cleaned in place: DOMPurify's own
 * whole-document mode re-wraps XHTML input inside a new <body>, which breaks
 * every section. A section that is not well-formed XML is cleaned and served
 * as HTML instead, which is how a browser would have shown it anyway. Either
 * way it opens with the offline policy.
 */
export function sanitizeBookSection(markup: string, mediaType: string): { markup: string; mediaType: string } {
    if (isXmlType(mediaType)) {
        const doc = new DOMParser().parseFromString(markup, 'application/xhtml+xml');
        if (!doc.querySelector('parsererror') && cleanedInPlace(doc)) {
            return withPolicyInXhtml(doc);
        }
    }
    const doc = new DOMParser().parseFromString(markup, 'text/html');
    bookPurifier().sanitize(doc.documentElement, { ...PURIFY_OPTIONS, PARSER_MEDIA_TYPE: 'text/html' });
    return { markup: withOfflinePolicy(`<!DOCTYPE html>\n${doc.documentElement.outerHTML}`), mediaType: 'text/html' };
}

/**
 * A section already parsed as HTML, cleaned in place by the same rules: the
 * EPUB viewer builds each chapter from such a document (EpubPreview.tsx). Its
 * own cleaning removed only scripts, frames, plugins and handlers, and kept
 * `<meta http-equiv="refresh">`, `<base>` and framesets: the chapter frame runs
 * the link bridge, so it allows scripts, and with that the browser honours a
 * refresh, which took the frame to the book author's page
 * (security-review-fixes-2026-10-07.md SC-68).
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
