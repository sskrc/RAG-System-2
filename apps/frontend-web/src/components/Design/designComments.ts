import type { PageError } from '../../chat/ui/sandboxMessage';
import type { DesignTarget } from './designTarget';

/** A comment on an element of the canvas, kept until it is sent (design-workspace-2026-11-23.md D5). */
export interface DesignComment {
    id: string;
    target: DesignTarget;
    text: string;
}

/**
 * The message the comments go as: which version, and for each the element (its
 * mark, a selector that finds it, the start of its words) and what to change.
 * The design rules tell the model to change those elements and nothing else
 * (ai_chat/design/mod.rs).
 */
export const commentMessage = (versionId: string, comments: readonly DesignComment[]): string => {
    const lines = [`デザイン領域の要素へのコメントです (版 chat:${versionId})。この版を元に、指した要素だけを直してください。`, ''];
    comments.forEach((comment, index) => {
        const { designId, selector, excerpt } = comment.target;
        const where = [designId ? `data-design-id="${designId}"` : null, `セレクタ ${selector}`, excerpt ? `文字「${excerpt}」` : null].filter(Boolean).join(' / ');
        lines.push(`${index + 1}. 要素: ${where}`);
        lines.push(`   コメント: ${comment.text}`);
    });
    return lines.join('\n');
};

/** What an error of the page is, in the message. */
const ERROR_KINDS: Record<PageError['kind'], string> = { error: '例外', rejection: '拒まれた Promise', console: 'console.error' };

/**
 * The message a running design's errors go as (design-scripts-run-2026-12-09.md D5): which version, and each error
 * as the page said it. The model can look into them with `design_run_script` and mends the design with `design_update`.
 */
export const scriptErrorMessage = (versionId: string, errors: readonly PageError[]): string => {
    const lines = [`デザイン領域でこの版 (chat:${versionId}) を動かすと、次のスクリプトのエラーが出ました。原因を調べて、この版を元に直してください。`, ''];
    errors.forEach((error, index) => {
        lines.push(`${index + 1}. [${ERROR_KINDS[error.kind]}] ${error.message}`);
    });
    return lines.join('\n');
};
