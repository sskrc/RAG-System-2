import React, { useMemo } from 'react';
import katex from 'katex';

/**
 * What KaTeX is held to for an expression a model wrote: no box larger than `maxSize` em (default:
 * none, so `\rule{1e9em}{1e9em}` or `\rule{}{}` makes a box of any size) and no more than `maxExpand`
 * macro expansions (default 1000), and links and `\includegraphics` stay off (`trust: false`: `\href`,
 * `\url` and `\includegraphics` are not drawn, and a `javascript:` address is not made one).
 * Used by the `$…$` and `$$…$$` of the document (rehype-katex) and by a ```math fence alike.
 */
export const KATEX_LIMITS = { maxSize: 50, maxExpand: 500, trust: false } as const;

/** A ```math (or ```katex) fence: the expression is its text, drawn as a display. */
const KatexBlock: React.FC<{ expression: string }> = ({ expression }) => {
    const rendered = useMemo(() => {
        try {
            return {
                html: katex.renderToString(expression, {
                    ...KATEX_LIMITS,
                    displayMode: true,
                    throwOnError: false,
                }),
                error: null,
            };
        } catch (err) {
            return {
                html: '',
                error: err instanceof Error ? err.message : String(err),
            };
        }
    }, [expression]);

    if (rendered.error) {
        return (
            <pre className="chat-md-katex-error">
                <code>{expression}</code>
            </pre>
        );
    }

    return (
        <div
            className="chat-md-katex-block"
            dangerouslySetInnerHTML={{ __html: rendered.html }}
        />
    );
};

export default KatexBlock;
