/**
 * Raw HTML of a document drawn as the text it was written as, before `rehype-raw` parses it (Issue #21,
 * github-issues-19-30-2026-12-04.md).
 *
 * `rehype-raw` parses the raw pieces of a document as one HTML stream. An opening `<script>`, `<style>` or
 * `<textarea>` (the elements whose content is text up to their own end tag) with no end tag turns
 * everything after it into its content, and the sanitizer then drops the element with its content: a
 * message `Test <script> & "quote"` was drawn as "Test". So a raw piece that opens one of them is text
 * here, whatever else it holds: the reader sees what was written, and nothing of it runs (the sanitizer
 * would drop the element anyway).
 *
 * `all` turns every raw piece into text: for what a person wrote (their own message), whose `<b>` is
 * what they typed and not markup to draw.
 */

interface HastNode {
    type: string;
    value?: string;
    children?: HastNode[];
}

/** The elements whose content the HTML parser reads as text up to their end tag (and `plaintext`, to the end). */
const TEXT_CONTENT_ELEMENT = /<\s*(script|style|textarea|title|xmp|iframe|noembed|noframes|noscript|plaintext)\b/i;

const visit = (node: HastNode, all: boolean): void => {
    for (const child of node.children ?? []) {
        if (child.type === 'raw' && (all || TEXT_CONTENT_ELEMENT.test(child.value ?? ''))) {
            child.type = 'text';
        } else {
            visit(child, all);
        }
    }
};

export const rehypeRawAsText = (options: { all?: boolean } = {}) => (tree: HastNode) => visit(tree, options.all ?? false);
