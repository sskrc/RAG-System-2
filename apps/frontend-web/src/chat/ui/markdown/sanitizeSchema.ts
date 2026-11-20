import { defaultSchema } from 'rehype-sanitize';
import type { Options as RehypeSanitizeOptions } from 'rehype-sanitize';

const VARIANTS = 'primary|secondary|success|danger|warning|info|light|dark';

/**
 * The classes a rendered document may carry (rehype-sanitize's `className`
 * rule in the schema below).
 *
 * Those ChatMarkdown.skin.css styles (the Bootstrap names documents written for
 * GROWI use), and those the markdown plugins put on (alerts, task lists,
 * footnotes). Nothing else: a list of whole Bootstrap families (`modal-*`,
 * `position-*`, `z-*`, `overflow-*`, `flex-*`, `mx-*`…) would name classes
 * nothing here styles, and some of them are a host page's own global classes:
 * a `modal-backdrop` in a reply drew the host's dialog over the whole screen.
 * `sanitizeSchema.test.ts` holds this list and ChatMarkdown.skin.css to one set.
 *
 * What the document writes is **not** what reaches the page: `rehypeChatClasses`
 * (right after the sanitizer) renames each of them to a `chat-md-` name, so a host
 * page that styles `.btn` or `.alert` (Bootstrap's own sheet, say) does not reach
 * the document, and the document's `.alert` is not the `chat-md-alert` callout.
 */
export const markdownClassNamePattern = new RegExp(
    '^(?:' +
        [
            'chat-md-alert(?:--[a-z]+)?',
            `alert(?:-(?:${VARIANTS}))?`,
            'badge',
            `bg-(?:${VARIANTS})`,
            'border(?:-0)?',
            `btn(?:-(?:${VARIANTS}|outline-primary|outline-secondary|sm|lg))?`,
            'card(?:-(?:body|footer|header|subtitle|text|title))?',
            'd-(?:block|flex|inline|inline-block|none)',
            'fst-italic',
            'fw-(?:bold|normal|semibold)',
            'gap-[1-3]',
            'lead',
            'm-0',
            'm[tby]-[1-3]',
            'p-[0-3]',
            'rounded(?:-0|-circle)?',
            'shadow(?:-sm)?',
            'table(?:-(?:bordered|hover|sm|striped))?',
            `text-bg-(?:${VARIANTS})`,
            `text-(?:${VARIANTS}|body|center|end|muted|start)`,
            'contains-task-list',
            'footnotes',
        ].join('|') +
        ')$',
);

/**
 * What the default schema lets every element carry that a reply has no use for and a page's own code can be moved by:
 * a key that focuses or clicks the element (`accesskey`), a place in the tab order (`tabindex`: a reply's `<div>` that takes
 * the keyboard from the composer), and the attributes of a form (there is none: `action`, `method`, `enctype`,
 * `accept-charset`, `accept`) and of microdata (`itemprop`).
 */
const NOT_FOR_A_REPLY: ReadonlySet<string> = new Set(['accessKey', 'tabIndex', 'action', 'method', 'encType', 'acceptCharset', 'accept', 'itemProp']);

const MEDIA_SOURCE_TAGS: ReadonlySet<string> = new Set(['picture', 'source']);

const attributesWithoutMediaSources = Object.fromEntries(
    Object.entries(defaultSchema.attributes ?? {}).filter(([name]) => !MEDIA_SOURCE_TAGS.has(name)),
);

/**
 * What raw HTML in a document may contain, for every place the chat draws a
 * Markdown document (its replies, the tool trace, a sub-agent's report, a card).
 *
 * `picture` and `source` are not in the table.
 * `<source srcset>` is an image address the document's image policy never sees:
 * the policy (`allowImageSrc`, the asset resolver) is applied to `<img src>`, and
 * an `<img>` inside `<picture>` is drawn from the `srcset` first. Taking the two
 * tags out leaves the `<img>`, which the policy does see. No element in the table
 * may carry `srcSet`; `sanitizeSchema.test.ts` checks that.
 */
export const sanitizeSchema: RehypeSanitizeOptions = {
    ...defaultSchema,
    tagNames: Array.from(new Set([
        ...(defaultSchema.tagNames || []),
        'button',
        'figcaption',
        'figure',
        'mark',
        'small',
    ])).filter((name) => !MEDIA_SOURCE_TAGS.has(name)),
    attributes: {
        ...attributesWithoutMediaSources,
        '*': [
            ...(defaultSchema.attributes?.['*'] || []).filter((attribute) => typeof attribute !== 'string' || !NOT_FOR_A_REPLY.has(attribute)),
            // `data-*` is not let through as a family: the chat's own markers (`data-chat-modal`,
            // `data-chat-inert`, `data-chat-keys`, `data-ai-chat-layer`) are data attributes that code
            // reads from the page, and a reply that wrote one on an element of its own would be read
            // as the chat's. Only the one the `:::note[label]` directive puts on (and the footnotes'
            // own, which the default schema names) passes.
            'dataAlertLabel',
            // A role names what the element is to a screen reader and to the page's own code (the host asks
            // for `[role=dialog]`): a reply may say an element is a picture or a note, not a dialog or a button.
            ['role', 'img', 'note', 'presentation', 'group'],
            // Only classes the document's own stylesheet styles.
            ['className', markdownClassNamePattern],
        ],
        a: [
            ...(defaultSchema.attributes?.a || []),
            ['target', '_blank', '_self', '_parent', '_top'],
            ['rel', 'noopener', 'noreferrer', 'nofollow', 'ugc'],
        ],
        button: [
            'ariaDescribedBy',
            'ariaLabel',
            'ariaLabelledBy',
            ['disabled', true],
            // A `button` of a reply is a button that does nothing: not `submit` or `reset`, which would send or clear the form of a host that puts the chat
            // inside one (the chat is in the page's own DOM). `ChatMarkdown` draws every one as `type="button"`, which is also what no `type` becomes.
            ['type', 'button'],
        ],
        img: [
            ...(defaultSchema.attributes?.img || []),
            'loading',
        ],
        td: [
            ...(defaultSchema.attributes?.td || []),
            ['align', 'left', 'center', 'right'],
        ],
        th: [
            ...(defaultSchema.attributes?.th || []),
            ['align', 'left', 'center', 'right'],
        ],
    },
    protocols: {
        ...defaultSchema.protocols,
        href: Array.from(new Set([...(defaultSchema.protocols?.href || []), 'tel'])),
    },
};
