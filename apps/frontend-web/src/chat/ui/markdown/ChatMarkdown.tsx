import React, { Fragment, memo, useMemo, useState } from 'react';
import ReactMarkdown, { type Components, type Options } from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';
import { ALERT_ICONS, ALERT_LABELS, getAlertType } from './alerts';
import CodeBlock from './codeBlock';
import { KATEX_LIMITS } from './katexBlock';
import { ImageSrcPolicyContext } from './markdownContext';
import { markdownBlocks, type MarkdownBlocks } from './markdownBlocks';
import { drawnAsText } from './inputLimits';
import { MarkdownBoundary } from './MarkdownBoundary';
import PlainText from './PlainText';
import { MarkdownLink, PlainMarkdownImage, ZoomableMarkdownImage } from './markdownImage';
import { normalizeLlmMathDelimiters } from './mathDelimiters';
import { CHAT_REMARK_PLUGINS } from './remarkPipeline';
import { rehypeChatClasses } from './rehypeChatClasses';
import { rehypeRawAsText } from './rehypeRawAsText';
import { sanitizeSchema } from './sanitizeSchema';
import './ChatMarkdown.skin.css';
import '../../../vendor/katex.css';

/**
 * The Markdown of the chat: an answer, the tool trace, a sub-agent's report, a card.
 *
 * What is written here is **not trusted**: the model wrote it, and the model writes what the documents it
 * read told it to. So it goes through the sanitizer (`sanitizeSchema.ts`: no script, no style, no handler,
 * no frame, a short list of classes, and no `data-*` of the chat's own markers) after the raw HTML is
 * parsed, KaTeX is held to a size and a number of expansions and has no links, a picture loads only where
 * `allowImageSrc` says, and the diagrams are cleaned of what can run before they are drawn
 * (`diagrams.tsx`). The classes the document wrote are the chat's own names by the time they reach the page
 * (`rehypeChatClasses.ts`).
 */

interface ChatMarkdownProps {
    content: string;
    /**
     * Rewrite LaTeX-style \(..\) / \[..\] delimiters to remark-math's $..$ /
     * $$..$$ before parsing. The answers of a model use the LaTeX style
     * heavily, so the chat's own opt in; a card's preview of a file keeps the source untouched.
     */
    normalizeMathDelimiters?: boolean;
    /**
     * Diagrams (Mermaid, PlantUML) and pictures open full screen on a tap, to
     * pinch and drag: on a phone the column shrinks a chart past reading. An
     * image inside a link stays a link.
     */
    zoomableMedia?: boolean;
    /**
     * Which images the document may load by itself. An image whose address fails
     * it becomes a link to that address, a PlantUML diagram whose server fails
     * it shows its source and a link, and a Mermaid diagram loses the references
     * that fail it. Required: there is no "this origin" default, a same-origin
     * GET carries the session (`chatImagePolicy.ts`).
     *
     * Pass a module-level or memoized function: it keys the memoized components below.
     */
    allowImageSrc: (src: string) => boolean;
    /**
     * Whether the raw HTML of the document is drawn as HTML (sanitized). False for what a person wrote: their
     * `<script>` or `<b>` is what they typed, drawn as text (`rehypeRawAsText.ts`).
     */
    rawHtml?: boolean;
    /**
     * The document is still being written: it is drawn a block at a time, so a chunk costs its last block and not
     * the whole of it (`markdownBlocks.ts`). What is on the page stays as it is when this goes back to false,
     * except where a definition or a footnote joins blocks far apart: that document is then drawn once as a whole.
     */
    streaming?: boolean;
}

/**
 * The rehype side, in the order that matters: keep as text the raw pieces that would swallow what follows them (`rehypeRawAsText.ts`),
 * parse the raw HTML, sanitize it, rename the classes it kept, and only then let KaTeX write its own.
 */
const REHYPE_PLUGINS: NonNullable<Options['rehypePlugins']> = [
    rehypeRawAsText,
    rehypeRaw,
    [rehypeSanitize, sanitizeSchema],
    rehypeChatClasses,
    [rehypeKatex, KATEX_LIMITS],
];

/** The same for what a person wrote: none of its raw HTML is parsed. */
const REHYPE_PLUGINS_TEXT_HTML: NonNullable<Options['rehypePlugins']> = [
    [rehypeRawAsText, { all: true }],
    [rehypeSanitize, sanitizeSchema],
    rehypeChatClasses,
    [rehypeKatex, KATEX_LIMITS],
];

/** One text of Markdown, drawn again only when it changes. No element of its own: the blocks of a document stand side by side in `.chat-md`. */
const MarkdownText = memo(({ text, components, rawHtml }: { text: string; components: Components; rawHtml: boolean }) => (
    <ReactMarkdown remarkPlugins={CHAT_REMARK_PLUGINS} rehypePlugins={rawHtml ? REHYPE_PLUGINS : REHYPE_PLUGINS_TEXT_HTML} components={components}>
        {text}
    </ReactMarkdown>
));
MarkdownText.displayName = 'MarkdownText';

const ChatMarkdown: React.FC<ChatMarkdownProps> = ({ content, normalizeMathDelimiters = false, zoomableMedia = false, allowImageSrc, rawHtml = true, streaming = false }) => {
    const processedContent = useMemo(
        () => (normalizeMathDelimiters ? normalizeLlmMathDelimiters(content) : content),
        [content, normalizeMathDelimiters],
    );

    // Built once per (policy, zoom) rather than on every render: react-markdown uses
    // these as component TYPES, and a new function each render remounted every
    // code block - re-running mermaid, and closing a diagram's lightbox the
    // moment anything above the document re-rendered.
    const components = useMemo<Components>(() => ({
        div({ node, className, children, ...props }) {
            void node; // keep react-markdown's hast node off the DOM element
            const alertType = getAlertType(className);
            if (!alertType) {
                return <div className={className} {...props}>{children}</div>;
            }

            const AlertIcon = ALERT_ICONS[alertType];
            const customLabel = (props as Record<string, unknown>)['data-alert-label'];
            return (
                <div className={className}>
                    <div className="chat-md-alert-heading">
                        <AlertIcon size={15} aria-hidden="true" />
                        {typeof customLabel === 'string' && customLabel ? customLabel : ALERT_LABELS[alertType]}
                    </div>
                    {children}
                </div>
            );
        },
        pre({ children }) {
            const child = React.Children.toArray(children)[0] as React.ReactElement | undefined;
            if (React.isValidElement(child)) {
                const props = child.props as { className?: string; children?: React.ReactNode; node?: { tagName?: string } };
                if (props.node?.tagName !== 'code') {
                    return (
                        <pre>
                            {children}
                        </pre>
                    );
                }

                return (
                    <CodeBlock className={props.className} zoomable={zoomableMedia}>
                        {props.children}
                    </CodeBlock>
                );
            }

            return (
                <pre>
                    {children}
                </pre>
            );
        },
        // A button of a document does nothing, and is never the one that sends the form of a host that holds the chat in one (a button with no type is a submit).
        button({ node, ...props }) {
            void node;
            return <button {...props} type="button" />;
        },
        code({ node, className, children, ...props }) {
            void node; // keep react-markdown's hast node off the DOM element
            return (
                <code className={className} {...props}>
                    {children}
                </code>
            );
        },
        a: MarkdownLink,
        img: zoomableMedia ? ZoomableMarkdownImage : PlainMarkdownImage,
    }), [zoomableMedia]);

    // A reply made of what the parser takes minutes over is not given to it (inputLimits.ts): its words, as they were written.
    const asText = useMemo(() => drawnAsText(content), [content]);

    // The blocks of a document seen being written, carried from one text to the next while rendering. One that comes
    // whole (a conversation opened again) has none.
    const [blocks, setBlocks] = useState<MarkdownBlocks | null>(null);
    if (!asText && (streaming || blocks) && blocks?.content !== processedContent) {
        setBlocks(markdownBlocks(blocks, processedContent));
    }
    if (asText) {
        return (
            <div className="chat-md">
                <PlainText content={content} />
            </div>
        );
    }

    return (
        <div className="chat-md">
            <ImageSrcPolicyContext.Provider value={allowImageSrc}>
                <MarkdownBoundary content={content}>
                    {blocks && (streaming || !blocks.crossReferences) ? blocks.blocks.map((block, index) => (
                        // By its place: the block being written is the same one when the next begins, so its code or diagram is not made again.
                        <Fragment key={index}>
                            {index > 0 && '\n'}
                            <MarkdownText text={block.text} components={components} rawHtml={rawHtml} />
                        </Fragment>
                    )) : <MarkdownText text={processedContent} components={components} rawHtml={rawHtml} />}
                </MarkdownBoundary>
            </ImageSrcPolicyContext.Provider>
        </div>
    );
};

export default memo(ChatMarkdown);
