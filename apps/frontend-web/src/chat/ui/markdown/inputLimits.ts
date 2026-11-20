/**
 * Whether a document is drawn as the text it is, because of what it is made of and not what it says.
 *
 * What the Markdown holds is what a model wrote, and a conversation is kept: a reply the parser takes minutes over freezes the page each time
 * the conversation is opened. The parser (micromark, with remark-directive) is not linear in some shapes of input, and a length limit does not
 * bound them (a few kilobytes are enough), so what is looked at is the shape, in one pass over the lines, before the parser is asked:
 *
 *  - a line that opens many containers in a row (`> > > …`, `- - - …`, `1. 1. 1. …`, `1. - 1. - …`), the nesting that a person does not write
 *    and that costs time with the square of it (and then the stack);
 *  - many lines that open a `:::name` directive (each is looked for a closing line to the end of the text: 6 KB of `:::note` is 2 s, 13 KB 8.6 s);
 *  - prose (outside the fences, which are drawn as text anyway) longer than a reader of one reply meets;
 *  - a great many emphasis marks (`*`, `_`, `~`) in the prose, which the parser pairs up with each other (20 KB of `*_` is 2 s, 40 KB 6.5 s).
 *
 * The numbers are measured (`inputLimits.test.tsx` holds the shapes at a fixed size; the record of the stage, 7.3, the times).
 */

/** A line that opens this many containers in a row is a hostile one (24 is deeper than any list or quote written by hand). */
export const MAX_LINE_NESTING = 24;
/** Lines that open a `:::name` directive: a real document has a few. */
export const MAX_DIRECTIVE_LINES = 64;
/** Characters of prose (the fences left out). 150,000 is the text of a short book chapter: drawn in about 0.2 s. */
export const MAX_PROSE_CHARS = 150_000;
/** `*`, `_` and `~` in the prose (10,000 take about 0.6 s). */
export const MAX_EMPHASIS_MARKS = 10_000;

const isSpace = (char: string | undefined) => char === ' ' || char === '\t';

/** How many container markers a line opens with, one after the other: `> `, `- `, `* `, `+ `, `1. `, `1) `. Stops past `MAX_LINE_NESTING`. */
export const nestingOfLine = (line: string): number => {
    let depth = 0;
    let at = 0;
    while (depth <= MAX_LINE_NESTING) {
        while (isSpace(line[at])) at += 1;
        const char = line[at];
        if (char === '>') {
            depth += 1;
            at += 1;
        } else if ((char === '-' || char === '*' || char === '+') && (isSpace(line[at + 1]) || at + 1 === line.length)) {
            depth += 1;
            at += 1;
        } else if (char !== undefined && char >= '0' && char <= '9') {
            let end = at;
            while (end < line.length && line[end] >= '0' && line[end] <= '9' && end - at < 10) end += 1;
            if ((line[end] === '.' || line[end] === ')') && (isSpace(line[end + 1]) || end + 1 === line.length)) {
                depth += 1;
                at = end + 1;
            } else {
                break;
            }
        } else {
            break;
        }
    }
    return depth;
};

const FENCE = /^ {0,3}(```|~~~)/;
const DIRECTIVE = /^ {0,3}:::+\s*[A-Za-z]/;

/** True when `content` is to be drawn as text (see the top of this file). One pass over the lines. */
export const drawnAsText = (content: string): boolean => {
    let fence: string | null = null;
    let prose = 0;
    let marks = 0;
    let directives = 0;
    let start = 0;
    while (start <= content.length) {
        let end = content.indexOf('\n', start);
        if (end === -1) end = content.length;
        const line = content.slice(start, end);
        start = end + 1;
        const opening = FENCE.exec(line);
        if (opening !== null) {
            fence = fence === null ? opening[1] : fence === opening[1] ? null : fence;
            continue;
        }
        if (fence !== null) continue;
        prose += line.length + 1;
        if (prose > MAX_PROSE_CHARS) return true;
        if (nestingOfLine(line) > MAX_LINE_NESTING) return true;
        if (DIRECTIVE.test(line)) {
            directives += 1;
            if (directives > MAX_DIRECTIVE_LINES) return true;
        }
        for (let at = 0; at < line.length; at += 1) {
            const char = line[at];
            if (char === '*' || char === '_' || char === '~') {
                marks += 1;
                if (marks > MAX_EMPHASIS_MARKS) return true;
            }
        }
    }
    return false;
};
