/** The thinking card's text: its folded line and its opened tail (ThinkingPanel.tsx). */

/** Lines an opened card draws of a thinking until "show all". */
export const THINKING_TAIL_LINES = 20;

const splitLines = (text: string) => text.replace(/\r\n?/g, '\n').split('\n');

/** The last line that is not blank. */
export const latestThinkingLine = (text = '') => {
    const lines = splitLines(text);
    for (let index = lines.length - 1; index >= 0; index -= 1) {
        if (lines[index].trim()) return lines[index];
    }
    return lines[lines.length - 1] || '';
};

/**
 * The last `count` lines of `text` (trailing blank lines dropped), and how
 * many lines came before them.
 */
export const thinkingTail = (text: string, count: number): { text: string; hidden: number } => {
    const lines = splitLines(text.trimEnd());
    const hidden = Math.max(0, lines.length - count);
    return { text: lines.slice(hidden).join('\n'), hidden };
};
