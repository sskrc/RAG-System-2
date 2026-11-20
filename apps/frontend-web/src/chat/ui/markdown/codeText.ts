/**
 * What a fenced block's text says of itself, and what is done to it before it is drawn.
 * (Here, not in `codeBlock.tsx`: a component file exports components only.)
 */

// A fence's info string is `lang`, or `lang:filename.ext` (the form GROWI's documents write).
export const parseCodeBlockMeta = (className?: string) => {
    const match = /language-([^\s]+)/.exec(className || '');
    const raw = match?.[1] || '';
    const separatorIndex = raw.indexOf(':');
    return {
        language: (separatorIndex >= 0 ? raw.slice(0, separatorIndex) : raw).toLowerCase(),
        filename: separatorIndex >= 0 ? raw.slice(separatorIndex + 1) : '',
    };
};

/**
 * The longest code that is coloured. highlight.js reads the whole text with regular expressions on the page's own
 * thread, and a model can write as much as it likes: past this the code is shown as it is. Not linear: for the worst of the languages (`cpp`, `c`,
 * `csharp`: a line of `if `) 8,000 characters take 0.18 s, 16,000 take 0.69 s, 20,000 1.1 s and 30,000 2.4 s, so the limit is a limit of time, and 16,000 is a second at most.
 */
export const MAX_HIGHLIGHT_CHARS = 16_000;

/**
 * highlight.js names its spans `hljs-keyword`, and those are the names any page that has a highlight.js theme
 * styles. They are the chat's: `chat-md-hljs-keyword`. Only the first word of a span's class is prefixed
 * (`title function_`), and the text inside is escaped, so a `class="hljs-` cannot be in it.
 */
export const prefixHighlightClasses = (html: string): string => html.replace(/class="hljs-/g, 'class="chat-md-hljs-');
