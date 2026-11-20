import { markdownClassNamePattern } from './sanitizeSchema';

/**
 * Renames the classes a document wrote to the chat's own, after the sanitizer
 * has kept only the allowed ones and before KaTeX adds its own.
 *
 * Two reasons. A host page that styles `.btn`, `.alert`, `.card` or `.table` (it
 * has Bootstrap, say) would draw the document with its rules, and the document
 * would be drawn the other way round too: the chat's rule for `.btn` reaches the
 * host's buttons if it is written for the bare name. And the document's `alert`
 * must not be the callout `chat-md-alert` that `> [!NOTE]` makes.
 *
 * A Bootstrap name becomes `chat-md-bs-<name>`; the names the markdown plugins put on (a task list and its items, the footnotes, their
 * heading for a screen reader and the link back) become `chat-md-<name>`. Everything else the
 * sanitizer let through is already the chat's (`chat-md-alert…`) or a name some
 * other step reads (`language-js` on a fence, which the code block takes the
 * language from).
 */

interface HastNode {
    type: string;
    properties?: Record<string, unknown>;
    children?: HastNode[];
}

/**
 * The names the markdown plugins put on, which the default schema lets through by name (`task-list-item` on an item, `sr-only` on the
 * footnotes' heading, `data-footnote-backref` on the link back), and the two the sheet styles. All are a page's to have as well (Bootstrap
 * hides `.sr-only`), so all are the chat's by the time they are drawn.
 */
const PLUGIN_CLASSES: Readonly<Record<string, string>> = {
    'contains-task-list': 'chat-md-task-list',
    'task-list-item': 'chat-md-task-list-item',
    footnotes: 'chat-md-footnotes',
    'sr-only': 'chat-md-sr-only',
    'data-footnote-backref': 'chat-md-footnote-backref',
};

/** The class a name of a document is drawn with. */
export const chatClassOf = (name: string): string => {
    if (name.startsWith('chat-md-')) return name;
    if (PLUGIN_CLASSES[name] !== undefined) return PLUGIN_CLASSES[name];
    if (markdownClassNamePattern.test(name)) return `chat-md-bs-${name}`;
    return name;
};

const rename = (node: HastNode): void => {
    const names = node.properties?.className;
    if (node.type === 'element' && Array.isArray(names)) {
        node.properties = { ...node.properties, className: names.map((name) => (typeof name === 'string' ? chatClassOf(name) : name)) };
    }
    node.children?.forEach(rename);
};

export const rehypeChatClasses = () => (tree: HastNode) => {
    rename(tree);
};
