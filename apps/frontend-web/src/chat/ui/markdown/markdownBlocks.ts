import ReactMarkdown from 'react-markdown';
import { CHAT_SYNTAX_PLUGINS } from './remarkPipeline';

/**
 * The document of an answer that is still being written, cut into blocks that can each be drawn on its own
 * (project-review-fixes-2026-12-26.md).
 *
 * Every chunk of an answer used to parse and draw the whole of it: 10,000 characters took 80 ms, once per frame.
 * CommonMark decides its blocks from the top down, a line at a time, so what comes later changes only the last
 * block. The blocks before it are kept as they are (`ChatMarkdown` memoizes each on its text), and the parser is
 * asked again only from the last block that a chunk can still change.
 *
 * The cut is made by the parser (the places of the document's top blocks), not by a reading of the text here, and
 * only where the two sides mean the same apart as together:
 *
 *  - after a blank line, before a line that starts at the margin and is written to its end: a last line half written
 *    (`2`, `-`) may still turn out to go on with the list above it;
 *  - not beside a `:::` or `::` directive: an unknown one is put back as text, joined to what is next to it;
 *  - not after code made by its indent (`isIndentedCode`);
 *  - not before raw HTML that opens nothing (`isClosingHtml`), and not inside raw HTML that is open: `rehype-raw` reads the raw pieces of a document as one stream, so a
 *    `<details>` holds the blocks up to its end tag. HTML this cannot follow (`rawHtmlOpen`) leaves the rest whole.
 *
 * What reaches over any distance is told by `crossReferences`: a link definition or a footnote changes blocks far
 * above it, and those are drawn right by the whole document only.
 */

/** A block of the document: its text, and where it starts. */
export interface MarkdownBlock {
    start: number;
    text: string;
    /** Holds a link definition or a footnote, which other blocks may name. */
    defines: boolean;
}

export interface MarkdownBlocks {
    /** The whole document the blocks were cut from. */
    content: string;
    blocks: readonly MarkdownBlock[];
    crossReferences: boolean;
}

interface MdNode {
    type: string;
    value?: string;
    children?: MdNode[];
    position?: { start: { offset?: number }; end: { offset?: number } };
}

/** The top blocks of `text`, as the chat's Markdown reads it. */
const topBlocks = (text: string): MdNode[] => {
    let found: MdNode[] = [];
    // The parser is react-markdown's own: a plugin ahead of the others takes the tree, and leaves none to draw.
    const take = () => (tree: MdNode) => {
        found = tree.children ?? [];
        tree.children = [];
    };
    ReactMarkdown({ children: text, remarkPlugins: [take, ...CHAT_SYNTAX_PLUGINS] });
    return found;
};

/** Elements that hold nothing: they open nothing. */
const VOID_ELEMENTS = new Set(['br', 'hr', 'img', 'wbr', 'input']);
/** Elements that end where their end tag is, whatever is around them. A table's parts, `svg`, `form` and the like do not. */
const PLAIN_ELEMENTS = new Set([
    'a', 'abbr', 'b', 'blockquote', 'button', 'center', 'cite', 'code', 'dd', 'del', 'details', 'dfn', 'div', 'dl', 'dt', 'em', 'figcaption', 'figure',
    'font', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'i', 'ins', 'kbd', 'li', 'mark', 'ol', 'p', 'pre', 'q', 's', 'samp', 'section', 'small', 'span',
    'strong', 'sub', 'summary', 'sup', 'u', 'ul', 'var',
]);
const TAG = /<(\/?)([a-z][a-z0-9]*)((?:"[^"<]*"|'[^'<]*'|[^'"<>])*)>/gi;
const COMMENT = /<!--[^<>]*-->/g;

/**
 * The elements a raw piece leaves open after `open`, or null when it cannot be told: an element outside the two
 * lists, an end tag that does not end the innermost, half a tag, a declaration. Null holds to the end of the document.
 */
export const rawHtmlOpen = (open: readonly string[], html: string): readonly string[] | null => {
    const stack = [...open];
    let known = true;
    const rest = html.replace(COMMENT, '').replace(TAG, (_whole, slash: string, tag: string) => {
        const name = tag.toLowerCase();
        if (VOID_ELEMENTS.has(name) && slash === '') return '';
        if (!PLAIN_ELEMENTS.has(name)) known = false;
        else if (slash === '') stack.push(name);
        else if (stack.pop() !== name) known = false;
        return '';
    });
    return known && !rest.includes('<') ? stack : null;
};

const DEFINITIONS = new Set(['definition', 'footnoteDefinition']);

/** Walks a block: whether it defines what others name, and what its raw HTML leaves open. */
const readBlock = (block: MdNode, open: readonly string[] | null): { defines: boolean; open: readonly string[] | null } => {
    let defines = DEFINITIONS.has(block.type);
    let stack = open;
    if (block.type === 'html' && stack !== null) stack = rawHtmlOpen(stack, block.value ?? '');
    for (const child of block.children ?? []) {
        const inside = readBlock(child, stack);
        defines ||= inside.defines;
        stack = inside.open;
    }
    return { defines, open: stack };
};

const isDirective = (block: MdNode) => block.type === 'containerDirective' || block.type === 'leafDirective';
/** Code by its indent: the parser takes an empty item (`-`) right after it for words, as if the code still went on. */
const isIndentedCode = (text: string, block: MdNode, from: number) => block.type === 'code' && !/[`~]/.test(text[from] ?? '');
/** Raw HTML that opens nothing (an end tag, a comment): the HTML parser reads a stray `</p>` otherwise at the head of a document than inside it. */
const isClosingHtml = (block: MdNode) => block.type === 'html' && !/^\s*<[a-z]/i.test(block.value ?? '');
const BLANK_LINE = /\n[ \t]*\r?\n/;

/** Whether the document can be cut between two top blocks (the raw HTML aside). `from`, `to`: the end of one and the start of the next. */
const cutBetween = (text: string, before: MdNode, after: MdNode, from: number, to: number): boolean => (
    !isDirective(before) && !isDirective(after) && !isClosingHtml(after)
    && !isIndentedCode(text, before, before.position?.start.offset ?? 0) && text[to - 1] === '\n' && BLANK_LINE.test(text.slice(from, to))
);

/** The blocks of `text`, which starts at `base` of the document. */
const cut = (text: string, base: number): MarkdownBlock[] => {
    let nodes: MdNode[];
    try {
        nodes = topBlocks(text);
    } catch {
        // What runs the parser out of stack is drawn as the text it is, by the boundary round the drawing (`MarkdownBoundary`).
        nodes = [];
    }
    const blocks: MarkdownBlock[] = [];
    let start = 0;
    let defines = false;
    let open: readonly string[] | null = [];
    nodes.forEach((node, index) => {
        const read = readBlock(node, open);
        defines ||= read.defines;
        open = read.open;
        const next = nodes[index + 1];
        if (!next) return;
        const from = node.position?.end.offset;
        const to = next.position?.start.offset;
        if (open === null || open.length > 0 || from === undefined || to === undefined || !cutBetween(text, node, next, from, to)) return;
        blocks.push({ start: base + start, text: text.slice(start, to), defines });
        start = to;
        defines = false;
        open = [];
    });
    blocks.push({ start: base + start, text: text.slice(start), defines });
    return blocks;
};

/** How many characters two documents begin with alike. */
const commonLength = (a: string, b: string): number => {
    if (b.startsWith(a)) return a.length;
    const end = Math.min(a.length, b.length);
    let at = 0;
    while (at < end && a[at] === b[at]) at += 1;
    return at;
};

/**
 * The blocks of `content`, taking over from `previous` those the change cannot reach. The change is most often more
 * text at the end, but not always: a `\]` that comes makes a formula of what was read as text since its `\[`
 * (`normalizeLlmMathDelimiters`), and the text of a finished answer is the server's.
 */
export const markdownBlocks = (previous: MarkdownBlocks | null, content: string): MarkdownBlocks => {
    if (previous?.content === content) return previous;
    let kept: readonly MarkdownBlock[] = [];
    let from = 0;
    if (previous) {
        const common = commonLength(previous.content, content);
        // The last block that surely starts where it did: its first line is there to the end, and unchanged.
        for (let at = previous.blocks.length - 1; at > 0; at -= 1) {
            const { start } = previous.blocks[at];
            const lineEnd = content.indexOf('\n', start);
            if (start < common && lineEnd !== -1 && lineEnd < common) {
                kept = previous.blocks.slice(0, at);
                from = start;
                break;
            }
        }
    }
    const blocks = [...kept, ...cut(content.slice(from), from)];
    return { content, blocks, crossReferences: blocks.some((block) => block.defines) };
};
