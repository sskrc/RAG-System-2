/**
 * A CHM page made safe to show in the app's own document: author HTML is cleaned (no script, style, frame or
 * form; no `style` attributes, which can fetch), images come out of the archive as blob URLs, links inside the
 * archive are marked for the viewer to follow, and links to anywhere else lose their address. Nothing is loaded
 * from the network.
 */
import createDOMPurify, { type DOMPurify as Purifier } from 'dompurify';
import type { ChmArchive } from './chmFile';

let purifier: Purifier | null = null;
const purify = (): Purifier => (purifier ??= createDOMPurify(window));

const FORBID_TAGS = ['style', 'link', 'meta', 'base', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'form', 'input', 'button', 'textarea', 'select', 'script', 'noscript', 'svg', 'math', 'audio', 'video', 'source', 'track'];
const FORBID_ATTR = ['style', 'srcset', 'background', 'action', 'formaction', 'ping'];
/** Only web and mail links survive sanitizing; both are made inert below. */
const ALLOWED_URI = /^(?:(?:https?|mailto|ms-its|mk):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i;

const IMAGE_TYPES: Record<string, string> = { gif: 'image/gif', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', bmp: 'image/bmp', webp: 'image/webp', ico: 'image/x-icon' };

/** `ref` as a path in the archive, relative to the page `base`: the `ms-its:x.chm::` prefix gone, `..` folded, `%20` decoded. */
export function resolveRef(base: string, ref: string): { path: string; fragment: string } {
    let r = ref.trim();
    const colons = r.indexOf('::');
    if (/^(?:ms-its|mk):/i.test(r) && colons >= 0) r = r.slice(colons + 2);
    const hash = r.indexOf('#');
    const fragment = hash >= 0 ? r.slice(hash + 1) : '';
    if (hash >= 0) r = r.slice(0, hash);
    const q = r.indexOf('?');
    if (q >= 0) r = r.slice(0, q);
    try { r = decodeURIComponent(r); } catch { /* as written */ }
    // `base` is a page's path; the table of contents passes `/` (the archive's root), whose directory is empty, not one empty name.
    const parts = r.startsWith('/') ? [] : base.split('/').slice(0, -1).filter((seg) => seg !== '');
    for (const seg of r.split('/')) {
        if (seg === '' || seg === '.') continue;
        if (seg === '..') parts.pop();
        else parts.push(seg);
    }
    return { path: `/${parts.join('/')}`, fragment };
}

export interface PreparedPage {
    fragment: DocumentFragment;
    /** Blob URLs made for the page's images; revoke them when the page goes. */
    urls: string[];
}

export function preparePage(html: string, path: string, archive: ChmArchive): PreparedPage {
    const fragment = purify().sanitize(html, {
        FORBID_TAGS,
        FORBID_ATTR,
        ALLOWED_URI_REGEXP: ALLOWED_URI,
        RETURN_DOM_FRAGMENT: true,
    }) as DocumentFragment;
    const urls: string[] = [];
    for (const img of Array.from(fragment.querySelectorAll('img'))) {
        const src = img.getAttribute('src') ?? '';
        img.removeAttribute('src');
        if (!src || /^[a-z][a-z0-9+.-]*:/i.test(src) && !/^(?:ms-its|mk):/i.test(src)) continue;
        const entry = archive.find(resolveRef(path, src).path);
        const type = IMAGE_TYPES[/\.([a-z0-9]+)$/i.exec(entry?.name ?? '')?.[1]?.toLowerCase() ?? ''];
        if (!entry || !type) continue;
        try {
            const url = URL.createObjectURL(new Blob([archive.read(entry) as BlobPart], { type }));
            urls.push(url);
            img.setAttribute('src', url);
        } catch { /* the image stays blank */ }
    }
    for (const a of Array.from(fragment.querySelectorAll('a[href]'))) {
        const href = a.getAttribute('href') ?? '';
        a.removeAttribute('href');
        a.removeAttribute('target');
        if (href.startsWith('#')) { a.setAttribute('data-chm-fragment', href.slice(1)); continue; }
        if (/^(?:https?|mailto):/i.test(href)) { a.setAttribute('title', href); continue; }
        const { path: target, fragment: hash } = resolveRef(path, href);
        if (archive.find(target)) a.setAttribute('data-chm', hash ? `${target}#${hash}` : target);
    }
    return { fragment, urls };
}
