import createDOMPurify, { type Config, type DOMPurify as Purifier } from 'dompurify';
import { withLeadingMeta } from '../../utils/htmlPreviewSrcDoc';
import { offlineDocumentPolicy } from '../../utils/offlineSrcDoc';

/**
 * The design area's canvas draws a design without its scripts
 * (design-workspace-2026-11-23.md, decision 4): the page is the model's,
 * written from whatever it had read, and its code runs only in the chat's two
 * frames (a design runs there as it opens, design-scripts-run-2026-12-09.md).
 * The canvas is where the app reaches into the page (comments, typing over
 * words, the tweaks, printing, the export), so what it shows is this copy:
 *
 * - DOMPurify cleans it (no script, no handler, no frame, no plugin, no
 *   `<base>`, `<meta>` or `<link>`), and lets through only addresses that stay
 *   in the page: a fragment (`#id`, an SVG `<use>`), and `data:` / `blob:`
 *   pictures, sounds and fonts. So no link leads anywhere and nothing names a
 *   server.
 * - The offline policy (`default-src 'none'`, inline styles only) is the first
 *   thing the frame's parser reads, with DNS prefetching off, so a `url()` in a
 *   style, an `@import` or a font is not fetched either.
 * - The frame is a sandbox without `allow-scripts` (DesignCanvas.tsx): nothing
 *   in it runs whatever got through. It keeps `allow-same-origin` so the canvas
 *   (the app's own script) can point at, edit and restyle its elements.
 */

/**
 * DOMPurify tests every attribute value outside its own short list against this
 * (an SVG's `viewBox` and `d`, a `width`, a cell's `colspan`), so it keeps the
 * default's shape: plain values pass. Where an address goes is held by the
 * hook below, on the attributes that name one.
 */
const PLAIN_VALUE = /^(?:(?:https?|mailto|tel|blob):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i;
/** The addresses a copy may keep: a fragment of the page, and pictures, sounds and fonts it carries. */
const IN_PAGE_ADDRESS = /^(?:#|blob:|data:(?:image|audio|video|font)\/)/i;
/** The attributes that name an address the browser would follow or fetch. */
const ADDRESS_ATTRIBUTES = new Set(['src', 'href', 'xlink:href', 'srcset', 'poster', 'background', 'action', 'formaction', 'data', 'cite', 'longdesc', 'manifest', 'codebase', 'ping', 'lowsrc', 'dynsrc', 'icon']);

const PURIFY: Config = {
    IN_PLACE: true,
    // `use` draws a symbol of the page's own SVG (`href="#icon"`); the address
    // rule below keeps any other.
    ADD_TAGS: ['html', 'head', 'body', 'title', 'use'],
    FORBID_TAGS: ['script', 'noscript', 'iframe', 'frame', 'frameset', 'object', 'embed', 'base', 'meta', 'link', 'portal'],
    FORBID_ATTR: ['action', 'formaction', 'ping', 'srcdoc', 'target'],
    ALLOWED_URI_REGEXP: PLAIN_VALUE,
};

let purifier: Purifier | null = null;

const designPurifier = (): Purifier => {
    // Its own instance, so no other caller's hooks apply.
    if (purifier) return purifier;
    const instance = createDOMPurify(window);
    instance.addHook('uponSanitizeAttribute', (_node, data) => {
        if (!ADDRESS_ATTRIBUTES.has(data.attrName.toLowerCase())) return;
        const value = data.attrValue.trim();
        // A `srcset` names several: each must stay in the page.
        const addresses = data.attrName.toLowerCase() === 'srcset' ? value.split(',').map((part) => part.trim().split(/\s+/)[0]) : [value];
        if (!addresses.every((address) => IN_PAGE_ADDRESS.test(address))) data.keepAttr = false;
    });
    purifier = instance;
    return instance;
};

/**
 * A style's addresses of other servers (`url(https://…)`, `url(//…)`) and its
 * imports, taken out. The policy already refuses them; this is so the copy does
 * not even name them.
 */
const OUTSIDE_URL = /url\(\s*(['"]?)\s*(?:[a-z][a-z0-9+.-]*:|\/\/)(?!(?:image|audio|video|font)\/)[^)]*\)/gi;
const IMPORT = /@import\b[^;]*;?/gi;

const withoutOutsideAddresses = (css: string): string => css
    .replace(IMPORT, '')
    .replace(OUTSIDE_URL, (match) => (/url\(\s*['"]?\s*(?:data:(?:image|audio|video|font)\/|blob:)/i.test(match) ? match : 'none'));

/** The meta the frame reads first: the offline policy, and no DNS prefetching. */
const LEADING_META = `<meta http-equiv="Content-Security-Policy" content="${offlineDocumentPolicy()}"><meta http-equiv="x-dns-prefetch-control" content="off">`;

/** The design as the canvas draws it: cleaned, and held to the offline policy. */
export function staticDesignDocument(html: string): string {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    designPurifier().sanitize(doc.documentElement, { ...PURIFY, PARSER_MEDIA_TYPE: 'text/html' });
    doc.querySelectorAll('style').forEach((style) => {
        style.textContent = withoutOutsideAddresses(style.textContent ?? '');
    });
    doc.querySelectorAll<HTMLElement>('[style]').forEach((element) => {
        element.setAttribute('style', withoutOutsideAddresses(element.getAttribute('style') ?? ''));
    });
    // The root's own start tag is read before the policy can govern anything,
    // so a style on it (`background: url(...)`) is not kept.
    doc.documentElement.removeAttribute('style');
    return withLeadingMeta(`<!DOCTYPE html>\n${doc.documentElement.outerHTML}`, LEADING_META);
}
