import { describe, expect, it } from 'vitest';
import { latexToHtml, stashMath } from '../latexToHtml';

describe('latexToHtml', () => {
    it('keeps the row breaks inside math (PA-268)', () => {
        const src = [
            'First line\\\\second line',
            '\\begin{align}',
            'a &= b \\\\',
            'c &= d',
            '\\end{align}',
            '$$f(x) = \\begin{cases} 1 & x > 0 \\\\ 0 & \\text{otherwise} \\end{cases}$$',
            '\\[ \\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix} \\]',
        ].join('\n');
        const html = latexToHtml(src);
        // Prose: `\\` is a line break.
        expect(html).toContain('First line\nsecond line');
        // Math: kept verbatim (only HTML-escaped) for KaTeX.
        expect(html).toContain('\\begin{align}\na &amp;= b \\\\\nc &amp;= d\n\\end{align}');
        expect(html).toContain('1 &amp; x &gt; 0 \\\\ 0 &amp; \\text{otherwise}');
        expect(html).toContain('\\begin{pmatrix} 1 &amp; 2 \\\\ 3 &amp; 4 \\end{pmatrix}');
    });

    it('does not rewrite prose commands inside math', () => {
        const html = latexToHtml('\\textbf{bold} and $\\textbf{x} + y$');
        expect(html).toBe('<strong>bold</strong> and $\\textbf{x} + y$');
    });

    it('still renders math inside a tabular cell', () => {
        const html = latexToHtml('\\begin{tabular}{cc}\nA & $x^2$ \\\\\nB & C\n\\end{tabular}');
        expect(html).toContain('<th style="border:1px solid var(--border-strong);padding:6px 10px;background:var(--bg-inset);">$x^2$</th>');
    });
});

describe('stashMath', () => {
    it('finds each kind of delimiter and leaves unclosed ones as text', () => {
        const { text, math } = stashMath('a $x$ b \\(y\\) c \\[z\\] d $$w$$ e \\begin{align*}p\\\\q\\end{align*} f $open');
        expect(math).toEqual(['$x$', '\\(y\\)', '\\[z\\]', '$$w$$', '\\begin{align*}p\\\\q\\end{align*}']);
        expect(text).toBe('a \uE000MATH_0\uE000 b \uE000MATH_1\uE000 c \uE000MATH_2\uE000 d \uE000MATH_3\uE000 e \uE000MATH_4\uE000 f $open');
    });

    it('treats escaped dollars and \\\\[2pt] as text', () => {
        const { text, math } = stashMath('costs \\$5 and \\$6\\\\[2pt]next');
        expect(math).toEqual([]);
        expect(text).toBe('costs \\$5 and \\$6\\\\[2pt]next');
    });

    it('ignores a dollar sign in a comment', () => {
        expect(latexToHtml('price % costs $5\nnext $x$')).toBe('price \nnext $x$');
    });
});

describe('placeholders', () => {
    it('a document cannot name one, and one in an address is not restored into the attribute', () => {
        const forged = latexToHtml('\\href{/@@HTML_BLOCK_0@@}{x} \\includegraphics{a.png} \uE000HTML_BLOCK_0\uE000');
        expect(forged).toContain('href="/@@HTML_BLOCK_0@@"');
        const placed = latexToHtml('\\includegraphics{a.png}\n\\href{\\includegraphics{b.png}}{x}');
        expect(placed).toContain('href="#"');
        expect(placed).not.toMatch(/href="[^"]*<div/);
    });
});
