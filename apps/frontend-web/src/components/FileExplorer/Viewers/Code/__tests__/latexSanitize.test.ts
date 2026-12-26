// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { sanitizeLatexHtml } from '../latexSanitize';
import { latexToHtml } from '../latexToHtml';

const render = (source: string): HTMLElement => {
    const host = document.createElement('div');
    host.innerHTML = sanitizeLatexHtml(latexToHtml(source));
    return host;
};

const attributeNames = (host: HTMLElement): string[] =>
    [...new Set(Array.from(host.querySelectorAll('*')).flatMap((el) => Array.from(el.attributes, (a) => a.name)))].sort();

// project-review-fixes-2026-12-26.md
describe('an address in a LaTeX source stays an address', () => {
    it.each([
        '\\url{https://a.example/\\href{https://b.example/ style=position:fixed;inset:0 onmouseover=probe() x=}{y}}',
        '\\href{https://a.example/\\textbf{x} style=position:fixed}{y}',
        '\\href{https://a.example/\\caption{x}{y}} style=position:fixed {z}',
        '\\href{https://a.example/" style="position:fixed}{y}',
        "\\url{https://a.example/' onclick='probe()}",
    ])('%s adds no attribute', (source) => {
        // The converted markup itself is already clean, not only what DOMPurify leaves of it.
        const raw = document.createElement('div');
        raw.innerHTML = latexToHtml(source);
        for (const host of [raw, render(source)]) {
            for (const link of host.querySelectorAll('a')) {
                expect(attributeNames(link.parentElement as HTMLElement).filter((n) => !['href', 'rel', 'target', 'style'].includes(n))).toEqual([]);
                expect(link.getAttribute('style')).toBeNull();
                expect(link.getAttribute('target')).toBe('_blank');
            }
            for (const el of host.querySelectorAll<HTMLElement>('[style]')) expect(el.getAttribute('style')).not.toContain('position');
        }
    });

    it('keeps ordinary links, an escaped quote included', () => {
        const link = render("\\href{https://a.example/o'b?x=1&y=2}{text}").querySelector('a')!;
        expect(link.getAttribute('href')).toBe("https://a.example/o'b?x=1&y=2");
        expect(link.getAttribute('rel')).toBe('noopener noreferrer');
        expect(link.textContent).toBe('text');
        expect(render('\\url{https://a.example/}').querySelector('a')!.textContent).toBe('https://a.example/');
    });
});

describe('what the converter writes survives', () => {
    it('headings, lists, tables with their rules, the figure box and the caption', () => {
        const source = [
            '\\section{S} \\subsection{T} \\subsubsection{U} \\textbf{b} \\emph{e} \\texttt{c}',
            '\\begin{itemize}', '\\item one', '\\end{itemize}', '\\begin{enumerate}', '\\item two', '\\end{enumerate}',
            '\\begin{tabular}{cc}', 'A & $x^2$ \\\\', 'B & C', '\\end{tabular}',
            '\\includegraphics{a.png}', '\\caption{cap}', '\\href{https://a.example/}{l}',
        ].join('\n');
        const raw = document.createElement('div');
        raw.innerHTML = latexToHtml(source);
        expect(render(source).innerHTML).toBe(raw.innerHTML);
        expect(raw.querySelector('th')!.getAttribute('style')).toContain('var(--border-strong)');
    });

    it('math reaches KaTeX as the text it was', () => {
        const math = '\\begin{align}\na &= b < c \\\\\nd &= e > f\n\\end{align}';
        expect(render(math).textContent).toBe(math);
    });
});
