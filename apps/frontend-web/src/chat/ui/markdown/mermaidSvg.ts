import createDOMPurify, { type Config, type DOMPurify as Purifier } from 'dompurify';

/**
 * The SVG a Mermaid chart comes back as, cleaned on the app's side.
 *
 * The chart is laid out in a sandboxed frame and only text comes back
 * (mermaidFrameClient.ts). That text is the answer of a page this module does
 * not control the inside of: mermaid's own escaping (`securityLevel: 'strict'`)
 * is a second reader of the chart, and a bug in it, or in a diagram type added
 * later, would put script into an SVG that then goes into the app's own DOM
 * through `dangerouslySetInnerHTML`. So the app cleans what it receives rather
 * than trust the frame's answer.
 *
 * What a chart legitimately holds is kept: its `<style>`, markers and
 * gradients, and the `<foreignObject>` that carries an HTML label, with the
 * HTML a label is made of. What can run is dropped: script, event handlers,
 * `javascript:` URLs, frames, plugins. The reader's image policy
 * (imagePolicy.ts) runs after this, on what is left.
 *
 * `use` stays, but it may only point inside the document: a `use` of another
 * file is how an SVG pulls in someone else's markup.
 */

const OPTIONS: Config = {
    USE_PROFILES: { svg: true, svgFilters: true, html: true },
    ADD_TAGS: ['foreignObject', 'use'],
    // HTML is allowed inside a foreignObject (the label of a node) and nowhere
    // else in the SVG.
    HTML_INTEGRATION_POINTS: { foreignobject: true },
    FORBID_TAGS: [
        'script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'base', 'meta', 'portal', 'animate', 'set', 'animateTransform', 'animateMotion',
        // What a label of HTML is not made of, and a reply is not to draw on the chat's page: a form and what is typed into it or pressed
        // (a password field in an answer), a picture or a sound that loads by itself, a dialog, a fold.
        'form', 'input', 'button', 'textarea', 'select', 'option', 'optgroup', 'datalist', 'fieldset', 'video', 'audio', 'source', 'track', 'dialog', 'details', 'summary',
    ],
    // `target` is how a link would take over a window; the link is shown as
    // text and opened by the reader. The rest take the keyboard or send a form.
    FORBID_ATTR: ['target', 'tabindex', 'accesskey', 'action', 'formaction', 'method', 'ping', 'autofocus', 'contenteditable', 'enctype', 'formmethod'],
};

/**
 * The chat's own markers are data attributes that its code reads off the page (`data-chat-modal`, `data-chat-inert`, `data-chat-keys`,
 * `data-ai-chat-layer`, `data-row-key`): a label of HTML in a chart must not write one. (Not every `data-*`: mermaid's own style reads `data-look`.)
 */
const CHATS_OWN_MARKER = /^data-(?:chat|ai-chat|row)/i;

const XHTML = 'http://www.w3.org/1999/xhtml';

/** The one `role` mermaid writes: the ones of the graphics ARIA module, on its own (SVG) elements. */
const GRAPHICS_ROLE = /^graphics-(?:document|symbol|object)(?: document)?$/;

/**
 * Whether a label's `style` may pin its box to the screen (`position: fixed` or `sticky`), where the chart is not. The value is read the way the
 * browser reads it, not as text: a comment (one between `position:` and `fixed`) is the same declaration. An escape (`posi\74ion`) or a `var()` is
 * nothing mermaid writes for a position, and is taken for one. The chart's box holds what a stylesheet could still pin
 * (`contain`, ChatMarkdown.skin.css).
 */
const pinsToTheScreen = (style: string): boolean => {
    if (style.includes('\\')) return true;
    const probe = document.createElement('div');
    // Names and keywords of CSS are the same in any case; not every parser takes a name in capitals.
    probe.style.cssText = style.toLowerCase();
    return !['', 'static', 'relative', 'absolute'].includes(probe.style.position.toLowerCase());
};

let purifier: Purifier | null = null;

const mermaidPurifier = (): Purifier => {
    if (purifier) return purifier;
    // Its own instance, so the hook does not apply to other callers.
    const instance = createDOMPurify(window);
    instance.addHook('uponSanitizeAttribute', (node, data) => {
        const name = data.attrName.toLowerCase();
        if (CHATS_OWN_MARKER.test(name)) data.keepAttr = false;
        // A role is the chart's own on an SVG element; on a label's HTML it is a claim to be a dialog or a button.
        if (name === 'role' && (node.namespaceURI === XHTML || !GRAPHICS_ROLE.test(data.attrValue.trim()))) data.keepAttr = false;
        if (name === 'style' && pinsToTheScreen(data.attrValue)) data.keepAttr = false;
    });
    instance.addHook('afterSanitizeAttributes', (node) => {
        // The HTML of a label has no use for an id (the page's `#spoof`, `#body`), and a name of the chat's own is not for it to wear. The ids inside the SVG are
        // what its markers, gradients and `use` point at, and stay.
        if (node.namespaceURI === XHTML) {
            node.removeAttribute('id');
            node.removeAttribute('name');
        }
        if (node.getAttribute('class')?.match(/(?:^|\s)(?:chat-|ai-chat)/)) {
            const kept = node.getAttribute('class')!.split(/\s+/).filter((name) => name !== '' && !/^(?:chat-|ai-chat)/.test(name));
            if (kept.length > 0) node.setAttribute('class', kept.join(' '));
            else node.removeAttribute('class');
        }
        if (node.localName !== 'use') return;
        for (const name of ['href', 'xlink:href']) {
            const value = node.getAttribute(name);
            if (value !== null && !value.trim().startsWith('#')) node.removeAttribute(name);
        }
    });
    purifier = instance;
    return instance;
};

/** `svg` is the frame's answer, untrusted text. Returns SVG markup. */
export const sanitizeMermaidSvg = (svg: string): string => {
    if (!svg) return svg;
    return mermaidPurifier().sanitize(svg, OPTIONS) as string;
};
