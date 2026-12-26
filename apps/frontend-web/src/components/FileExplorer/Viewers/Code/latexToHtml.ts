// LaTeX source -> the HTML the LaTeX preview typesets. Prose commands become
// HTML here; math is left as text with its delimiters for KaTeX's auto-render
// to find in the DOM (LatexPreview).
//
// Math is set aside before anything rewrites the text and put back verbatim at
// the end. `\\` is a line break in prose but a row separator inside math (align,
// cases, matrices): replacing it everywhere collapsed every multi-line formula
// onto one row (PA-268), and the prose rewrites (\textbf, \item, tabular) have
// no business inside math either.

/** Top-level display environments KaTeX typesets (katex 0.16). */
const MATH_ENVIRONMENTS = ['equation', 'equation*', 'align', 'align*', 'gather', 'gather*', 'alignat', 'alignat*', 'CD'];

export interface MathDelimiter { left: string; right: string; display: boolean }

/** What auto-render looks for; the same list decides what is set aside as math. */
export const LATEX_MATH_DELIMITERS: MathDelimiter[] = [
    { left: '$$', right: '$$', display: true },
    { left: '$', right: '$', display: false },
    { left: '\\(', right: '\\)', display: false },
    { left: '\\[', right: '\\]', display: true },
    ...MATH_ENVIRONMENTS.map(env => ({ left: `\\begin{${env}}`, right: `\\end{${env}}`, display: true })),
];

const escapeHtml = (s: string) =>
    s
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

/** Index of `closer` at or after `from`, skipping backslash escapes, or -1. */
function findCloser(s: string, closer: string, from: number): number {
    for (let i = from; i < s.length; i++) {
        if (s.startsWith(closer, i)) return i;
        if (s[i] === '\\') i++;
    }
    return -1;
}

/**
 * Brackets the placeholders of math and of pre-rendered HTML. A private-use
 * character, removed from the input first, so a document cannot write a
 * placeholder of its own (`@@HTML_BLOCK_0@@` in an address used to put the
 * block's markup inside the `href`).
 */
const MARK = '\uE000';

/**
 * Replaces each math span (delimiters included) with `⟦MATH_n⟧` (between
 * private-use marks, `MARK`) and returns the spans. A delimiter with no closer
 * is left as text.
 */
export function stashMath(s: string): { text: string; math: string[] } {
    const math: string[] = [];
    let out = '';
    let i = 0;
    let copied = 0;
    while (i < s.length) {
        const ch = s[i];
        if (ch !== '$' && ch !== '\\') { i++; continue; }
        // Longest opener first: `$$` before `$`.
        const open = ch === '$'
            ? (s[i + 1] === '$' ? LATEX_MATH_DELIMITERS[0] : LATEX_MATH_DELIMITERS[1])
            : LATEX_MATH_DELIMITERS.find(d => d.left.startsWith('\\') && s.startsWith(d.left, i));
        if (!open) {
            // Any other control sequence, `\\` and `\$` included: step over the
            // escaped character so `\\[2pt]` is not read as `\[`.
            i += 2;
            continue;
        }
        const close = findCloser(s, open.right, i + open.left.length);
        if (close === -1) { i += open.left.length; continue; }
        const end = close + open.right.length;
        out += s.slice(copied, i) + `${MARK}MATH_${math.length}${MARK}`;
        math.push(s.slice(i, end));
        i = copied = end;
    }
    return { text: out + s.slice(copied), math };
}

/** The document body with preamble and comments removed, math set aside. */
function prepare(value: string): { text: string; math: string[] } {
    // Keep content between \begin{document} and \end{document} if present.
    // The placeholders' mark is taken out of the text first, so only the
    // converter writes one (github-issues-2-13-2026-11-24.md A10).
    let content = value.replaceAll(MARK, '');
    const startDoc = content.indexOf('\\begin{document}');
    const endDoc = content.indexOf('\\end{document}');

    if (startDoc !== -1 && endDoc !== -1) {
        content = content.substring(startDoc + 16, endDoc);
    } else if (startDoc !== -1) {
        content = content.substring(startDoc + 16);
    }

    // Remove common preamble commands.
    content = content.replace(/\\documentclass(\[.*?\])?\{.*?\}/g, '');
    content = content.replace(/\\usepackage(\[.*?\])?\{.*?\}/g, '');
    content = content.replace(/\\title\{.*?\}/g, '');
    content = content.replace(/\\author\{.*?\}/g, '');
    content = content.replace(/\\date\{.*?\}/g, '');
    content = content.replace(/\\maketitle/g, '');
    content = content.replace(/\\tableofcontents/g, '');

    // Remove comment lines while keeping escaped \%. Before looking for math,
    // as TeX does: a `$` in a comment opens nothing.
    content = content
        .split('\n')
        .map((line) => {
            const idx = line.indexOf('%');
            if (idx === -1) return line;
            if (idx > 0 && line[idx - 1] === '\\') return line;
            return line.slice(0, idx);
        })
        .join('\n');

    const { text, math } = stashMath(content);
    content = text.replace(/\\newpage/g, '\n\n');
    // Only normalize simple text layout commands; math keeps its `\\`.
    content = content.replace(/\\\\|\\newline/g, '\n');

    return { text: content.trim(), math };
}

export function latexToHtml(value: string): string {
    const { text, math } = prepare(value);
    const blocks: string[] = [];
    const stashHtml = (htmlBlock: string) => {
        const id = blocks.length;
        blocks.push(htmlBlock);
        return `${MARK}HTML_BLOCK_${id}${MARK}`;
    };

    // Only allow safe link schemes; reject javascript:/data:/etc. The input is
    // already HTML-escaped at this point, so we normalise before testing.
    const sanitizeUrl = (rawUrl: string): string => {
        const url = rawUrl.trim();
        // A placeholder (`\includegraphics` or math put in the address) would put
        // markup into the attribute when it is restored.
        if (url.includes(MARK)) return '#';
        // The document's own quotes and angle brackets are entities by now, so a
        // bare one is markup an earlier replacement put inside the address.
        if (/[<>"']/.test(url)) return '#';
        const probe = url.replace(/&amp;/g, '&');
        return /^(https?:\/\/|mailto:|\/|#)/i.test(probe) ? url : '#';
    };

    const escapeInline = (s: string) => escapeHtml(s.trim());
    const renderTabular = (body: string) => {
        const rows = body
            .split('\n')
            .map((r) => r.trim())
            .filter((r) => r.length > 0)
            .filter((r) => !['\\toprule', '\\midrule', '\\bottomrule', '\\hline'].includes(r))
            .map((r) => r.replace(/\\\\\s*$/, ''));

        if (rows.length === 0) return '';

        const cells = rows.map((r) => r.split('&').map((c) => escapeInline(c)));
        const header = cells[0];
        const bodyRows = cells.slice(1);

        // The markup below is injected into `containerRef`, i.e. into OUR
        // document rather than into an iframe, so a `var()` here resolves
        // against the `data-theme="light"` wrapper the container sits in.
        // `--border-strong` and not `--border-color`: this is a full grid
        // drawn on every cell, and at the weaker weight the rules all but
        // vanish on white paper.
        return `
            <table style="border-collapse:collapse;width:100%;margin:12px 0;">
                <thead>
                    <tr>${header.map((c) => `<th style="border:1px solid var(--border-strong);padding:6px 10px;background:var(--bg-inset);">${c}</th>`).join('')}</tr>
                </thead>
                <tbody>
                    ${bodyRows.map((row) => `<tr>${row.map((c) => `<td style="border:1px solid var(--border-strong);padding:6px 10px;">${c}</td>`).join('')}</tr>`).join('')}
                </tbody>
            </table>
        `;
    };

    let source = text;

    // Convert tabular blocks first (before global HTML escaping).
    source = source.replace(/\\begin\{tabular\}\{[^}]*\}([\s\S]*?)\\end\{tabular\}/g, (_m, body) => {
        return stashHtml(renderTabular(body));
    });

    // Render figure include as a lightweight placeholder.
    source = source.replace(/\\includegraphics(?:\[[^\]]*\])?\{([^}]*)\}/g, (_m, path) => {
        return stashHtml(
            `<div style="margin:12px 0;padding:10px 12px;border:1px solid var(--border-strong);border-radius:6px;background:var(--bg-inset);color:var(--text-secondary);">[image: ${escapeInline(path)}]</div>`,
        );
    });

    let html = escapeHtml(source);

    // Convert common prose-level LaTeX commands to HTML (math is set aside).
    html = html.replace(/\\section\*?\{([^}]*)\}/g, '<h2>$1</h2>');
    html = html.replace(/\\subsection\*?\{([^}]*)\}/g, '<h3>$1</h3>');
    html = html.replace(/\\subsubsection\*?\{([^}]*)\}/g, '<h4>$1</h4>');
    html = html.replace(/\\textbf\{([^}]*)\}/g, '<strong>$1</strong>');
    html = html.replace(/\\textit\{([^}]*)\}/g, '<em>$1</em>');
    html = html.replace(/\\emph\{([^}]*)\}/g, '<em>$1</em>');
    html = html.replace(/\\texttt\{([^}]*)\}/g, '<code>$1</code>');
    html = html.replace(/\\LaTeX(?:\{\})?/g, 'LaTeX');
    html = html.replace(/\\TeX(?:\{\})?/g, 'TeX');
    // The opening tag is set aside like the blocks: the replacements below, and
    // `\url` after `\href`, never see the inside of an attribute.
    const openLink = (url: string) =>
        stashHtml(`<a href="${sanitizeUrl(url)}" target="_blank" rel="noopener noreferrer">`);
    html = html.replace(/\\href\{([^}]*)\}\{([^}]*)\}/g, (_m, url, text) => `${openLink(url)}${text}</a>`);
    html = html.replace(/\\url\{([^}]*)\}/g, (_m, url) => `${openLink(url)}${url}</a>`);
    html = html.replace(/\\begin\{itemize\}/g, '<ul>');
    html = html.replace(/\\end\{itemize\}/g, '</ul>');
    html = html.replace(/\\begin\{enumerate\}/g, '<ol>');
    html = html.replace(/\\end\{enumerate\}/g, '</ol>');
    html = html.replace(/\\item\s+([^\n]+)/g, '<li>$1</li>');
    html = html.replace(/\\begin\{table\}(?:\[[^\]]*\])?/g, '');
    html = html.replace(/\\end\{table\}/g, '');
    html = html.replace(/\\begin\{figure\}(?:\[[^\]]*\])?/g, '');
    html = html.replace(/\\end\{figure\}/g, '');
    html = html.replace(/\\centering/g, '');
    html = html.replace(/\\caption\{([^}]*)\}/g, '<div style="margin:6px 0 14px;color:var(--text-muted);font-style:italic;">$1</div>');

    // Restore pre-rendered HTML blocks, then the math (a tabular cell can hold
    // math, so after the blocks). Math goes back as escaped text for KaTeX.
    html = html.replace(new RegExp(`${MARK}HTML_BLOCK_(\\d+)${MARK}`, 'g'), (_m, idx) => blocks[Number(idx)] || '');
    html = html.replace(new RegExp(`${MARK}MATH_(\\d+)${MARK}`, 'g'), (_m, idx) => escapeHtml(math[Number(idx)] ?? ''));

    return html;
}
