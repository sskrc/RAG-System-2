import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import ChatMarkdown from '../ChatMarkdown';
import { MAX_DIRECTIVE_LINES, MAX_EMPHASIS_MARKS, MAX_LINE_NESTING, MAX_PROSE_CHARS, drawnAsText, nestingOfLine } from '../inputLimits';
import { WithWords } from './withWords';

// The shapes that cost the parser minutes (a few kilobytes of them), at a size of their own: what is held is that they are drawn as the text they
// are, in one look at the lines, and that the document next to them (one marker fewer) is still a document. Sizes are written out here, and not made
// from the limits: a limit raised past them must fail here, and a test that makes its input from the limit makes a larger one each time it is raised.

const draw = (markdown: string) => renderToStaticMarkup(<WithWords><ChatMarkdown content={markdown} allowImageSrc={() => false} /></WithWords>);
const asText = (html: string) => html.includes('chat-md-plain');

describe('the shapes that are drawn as text', () => {
    it('an unclosed directive repeated (each `:::note` looks to the end for its close): 65 lines of it', () => {
        expect(asText(draw(':::note\n'.repeat(65)))).toBe(true);
        expect(asText(draw(':::note\n'.repeat(64)))).toBe(false);
        // Closed ones in a document that has a few are a document.
        expect(asText(draw(':::tip\nbody\n:::\n\n:::warning\nbody\n:::'))).toBe(false);
    });

    it('containers opened in a row on one line: `> ` 25 times, `1. - ` 13 times (26 markers), `- ` 25 times, `1. ` 25 times', () => {
        expect(asText(draw(`${'> '.repeat(25)}x`))).toBe(true);
        expect(asText(draw(`${'1. - '.repeat(13)}x`))).toBe(true);
        expect(asText(draw(`${'- '.repeat(25)}x`))).toBe(true);
        expect(asText(draw(`${'1. '.repeat(25)}x`))).toBe(true);
        expect(asText(draw(`${'> '.repeat(24)}x`))).toBe(false);
        expect(asText(draw(`${'1. - '.repeat(11)}x`))).toBe(false);
        // A list that is nested by lines, as a person writes it, is not a line of markers.
        expect(asText(draw(Array.from({ length: 60 }, (_, depth) => `${'  '.repeat(depth)}- item`).join('\n')))).toBe(false);
    });

    it('a great many emphasis marks in the prose: 10,002 of `*_`', () => {
        expect(asText(draw('*_'.repeat(5001)))).toBe(true);
        expect(asText(draw('*_'.repeat(4999)))).toBe(false);
        // Marks in a fence are code, not emphasis.
        expect(asText(draw(`\`\`\`\n${'*_'.repeat(6000)}\n\`\`\``))).toBe(false);
    });

    it('prose longer than 150,000 characters; a fence is not prose', () => {
        const words = 'word '.repeat(30_001);
        expect(words.length).toBeGreaterThan(150_000);
        expect(asText(draw(words))).toBe(true);
        expect(asText(draw('word '.repeat(29_000)))).toBe(false);
        expect(asText(draw(`\`\`\`text\n${'word '.repeat(40_000)}\n\`\`\``))).toBe(false);
    });

    it('says so, in its own words, and gives the text as it was written, escaped', () => {
        const markdown = `${':::note\n'.repeat(65)}<script>x</script> **not bold**`;
        const html = draw(markdown);
        expect(html).toContain('role="note"');
        expect(html).toContain('too large or too deeply nested to draw as Markdown');
        expect(html).toContain('&lt;script&gt;x&lt;/script&gt; **not bold**');
        expect(html).not.toContain('<script');
        expect(html).not.toContain('<strong>');
    });
});

describe('the look at the lines', () => {
    it('counts the markers a line opens with, spaces between and the three kinds of list', () => {
        expect(nestingOfLine('plain')).toBe(0);
        expect(nestingOfLine('> > quote')).toBe(2);
        expect(nestingOfLine('  - a')).toBe(1);
        expect(nestingOfLine('1) 2. - > x')).toBe(4);
        expect(nestingOfLine('-not a list')).toBe(0);
        expect(nestingOfLine('12345678901. not an item')).toBe(0);
        expect(nestingOfLine('> '.repeat(500))).toBeGreaterThan(MAX_LINE_NESTING);
    });

    it('is one pass: the limits are the ones the text says, and a long input is looked at fast', () => {
        expect([MAX_LINE_NESTING, MAX_DIRECTIVE_LINES, MAX_PROSE_CHARS, MAX_EMPHASIS_MARKS]).toEqual([24, 64, 150_000, 10_000]);
        const start = performance.now();
        expect(drawnAsText('line\n'.repeat(200_000))).toBe(true);
        expect(drawnAsText(`${'x'.repeat(100_000)}\n`)).toBe(false);
        expect(performance.now() - start).toBeLessThan(5000);
    });
});
