import React, { useEffect, useRef, useMemo } from 'react';
import 'katex/dist/katex.min.css';
import renderMathInElement from 'katex/dist/contrib/auto-render.mjs';

interface LatexPreviewProps {
    value: string;
}

const LatexPreview: React.FC<LatexPreviewProps> = ({ value }) => {
    const containerRef = useRef<HTMLDivElement>(null);

    const processedValue = useMemo(() => {
        // Keep content between \begin{document} and \end{document} if present.
        let content = value;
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
        content = content.replace(/\\newpage/g, '\n\n');

        // Keep math delimiters as-is; only normalize simple text layout commands.
        content = content.replace(/\\\\|\\newline/g, '\n');

        // Remove comment lines while keeping escaped \%.
        content = content
            .split('\n')
            .map((line) => {
                const idx = line.indexOf('%');
                if (idx === -1) return line;
                if (idx > 0 && line[idx - 1] === '\\') return line;
                return line.slice(0, idx);
            })
            .join('\n');

        return content.trim();
    }, [value]);

    const renderedHtml = useMemo(() => {
        const blocks: string[] = [];
        const stashHtml = (htmlBlock: string) => {
            const id = blocks.length;
            blocks.push(htmlBlock);
            return `@@HTML_BLOCK_${id}@@`;
        };

        const escapeHtml = (s: string) =>
            s
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#39;');

        // Only allow safe link schemes; reject javascript:/data:/etc. The input is
        // already HTML-escaped at this point, so we normalise before testing.
        const sanitizeUrl = (rawUrl: string): string => {
            const url = rawUrl.trim();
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

        let source = processedValue;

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

        // Convert common prose-level LaTeX commands to HTML without touching math delimiters.
        html = html.replace(/\\section\*?\{([^}]*)\}/g, '<h2>$1</h2>');
        html = html.replace(/\\subsection\*?\{([^}]*)\}/g, '<h3>$1</h3>');
        html = html.replace(/\\subsubsection\*?\{([^}]*)\}/g, '<h4>$1</h4>');
        html = html.replace(/\\textbf\{([^}]*)\}/g, '<strong>$1</strong>');
        html = html.replace(/\\textit\{([^}]*)\}/g, '<em>$1</em>');
        html = html.replace(/\\emph\{([^}]*)\}/g, '<em>$1</em>');
        html = html.replace(/\\texttt\{([^}]*)\}/g, '<code>$1</code>');
        html = html.replace(/\\LaTeX(?:\{\})?/g, 'LaTeX');
        html = html.replace(/\\TeX(?:\{\})?/g, 'TeX');
        html = html.replace(/\\href\{([^}]*)\}\{([^}]*)\}/g, (_m, url, text) =>
            `<a href="${sanitizeUrl(url)}" target="_blank" rel="noopener noreferrer">${text}</a>`);
        html = html.replace(/\\url\{([^}]*)\}/g, (_m, url) => {
            const safe = sanitizeUrl(url);
            return `<a href="${safe}" target="_blank" rel="noopener noreferrer">${url}</a>`;
        });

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

        // Restore pre-rendered HTML blocks.
        html = html.replace(/@@HTML_BLOCK_(\d+)@@/g, (_m, idx) => blocks[Number(idx)] || '');

        return html;
    }, [processedValue]);

    useEffect(() => {
        if (containerRef.current) {
            containerRef.current.innerHTML = renderedHtml;
            (renderMathInElement as any)(containerRef.current, {
                delimiters: [
                    { left: '$$', right: '$$', display: true },
                    { left: '$', right: '$', display: false },
                    { left: '\\(', right: '\\)', display: false },
                    { left: '\\[', right: '\\]', display: true },
                    { left: '\\begin{equation}', right: '\\end{equation}', display: true },
                    { left: '\\begin{align}', right: '\\end{align}', display: true },
                    { left: '\\begin{gather}', right: '\\end{gather}', display: true },
                    { left: '\\begin{CD}', right: '\\end{CD}', display: true }
                ],
                throwOnError: false
            });
        }
    }, [renderedHtml]);

    // We are the ones typesetting this document, so the page is a light theme
    // island rather than a second hand-written palette: `data-theme="light"`
    // makes every token inside - the paper and ink of `.vw-paper`, and the
    // rules and fills in the generated markup above - resolve to its light
    // value. A LaTeX source is a white page with dark ink whatever the app
    // chrome around it is doing.
    return (
        <div className="vw-paper vw-scroll" data-theme="light" style={{
            height: '100%',
            overflowY: 'auto',
            padding: 'var(--space-9) var(--space-12)',
            lineHeight: 'var(--leading-normal)',
            fontSize: 'var(--text-4)'
        }}>
            <div
                ref={containerRef}
                style={{
                    maxWidth: '800px',
                    margin: '0 auto',
                    whiteSpace: 'pre-wrap',
                    fontFamily: 'serif'
                }}
            />
        </div>
    );
};

export default LatexPreview;
