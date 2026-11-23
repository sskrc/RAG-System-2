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
