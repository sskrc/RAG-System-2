import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { HLJSApi } from 'highlight.js';
import { Check, Copy } from 'lucide-react';
import { copyTextToClipboard } from '../clipboard';
import { MAX_HIGHLIGHT_CHARS, parseCodeBlockMeta, prefixHighlightClasses } from './codeText';
import DelimitedTable from './delimitedTable';
import { DELIMITED_TABLE_LANGUAGES } from './delimitedText';
import { MermaidDiagram, PlantUmlDiagram } from './diagrams';
import KatexBlock from './katexBlock';

let hljsPromise: Promise<HLJSApi> | null = null;

const loadHighlighter = () => {
    if (!hljsPromise) {
        hljsPromise = import('highlight.js/lib/common').then((mod) => mod.default);
    }
    return hljsPromise;
};

const HighlightedCode: React.FC<{ code: string; language: string }> = ({ code, language }) => {
    const [result, setResult] = useState<{ language: string; html: string } | null>(null);
    const tooLong = code.length > MAX_HIGHLIGHT_CHARS;

    useEffect(() => {
        if (!language || tooLong) return;

        let cancelled = false;

        loadHighlighter()
            .then((hljs) => {
                if (cancelled || !hljs.getLanguage(language)) return;
                setResult({ language, html: prefixHighlightClasses(hljs.highlight(code, { language, ignoreIllegals: true }).value) });
            })
            .catch(() => {
                // highlight.js unavailable — plain rendering below is the fallback
            });

        return () => {
            cancelled = true;
        };
    }, [code, language, tooLong]);

    if (!language || tooLong || result?.language !== language) {
        return <code>{code}</code>;
    }

    // highlight.js escapes the source before emitting its span markup.
    return <code className="chat-md-hljs" dangerouslySetInnerHTML={{ __html: result.html }} />;
};

const CodeBlockCopyButton: React.FC<{ code: string }> = ({ code }) => {
    const { t } = useTranslation();
    const [copied, setCopied] = useState(false);
    const resetTimerRef = useRef<number | null>(null);

    useEffect(() => () => {
        if (resetTimerRef.current !== null) {
            window.clearTimeout(resetTimerRef.current);
        }
    }, []);

    const handleCopy = async () => {
        const success = await copyTextToClipboard(code);
        if (!success) return;

        setCopied(true);
        if (resetTimerRef.current !== null) {
            window.clearTimeout(resetTimerRef.current);
        }
        resetTimerRef.current = window.setTimeout(() => {
            setCopied(false);
            resetTimerRef.current = null;
        }, 1200);
    };

    return (
        <button
            type="button"
            onClick={() => void handleCopy()}
            className="chat-md-code-copy"
            aria-label={t('chat.ui.markdown.copyCode')}
            title={t('chat.ui.markdown.copyCode')}
        >
            {copied ? <Check size={12} /> : <Copy size={12} />}
        </button>
    );
};

/** Code in a box: its language (or file name) over it, and a copy button. */
const PlainCode: React.FC<{ code: string; language: string; filename: string }> = ({ code, language, filename }) => {
    const isSingleLine = !code.includes('\n');
    // A filename always warrants the header bar, even for one-liners.
    const compact = isSingleLine && !filename;

    return (
        <div className={`chat-md-code-block${compact ? ' chat-md-code-block--single-line' : ''}`}>
            {!compact && (
                <div className="chat-md-code-header">
                    {filename ? (
                        <span className="chat-md-code-filename">{filename}</span>
                    ) : (
                        <span className="chat-md-code-language">{language || 'text'}</span>
                    )}
                    <CodeBlockCopyButton code={code} />
                </div>
            )}
            {compact && <CodeBlockCopyButton code={code} />}
            <pre>
                <HighlightedCode code={code} language={language} />
            </pre>
        </div>
    );
};

/** What a fence is drawn as: a diagram, a formula, a table, or code. */
const CodeBlock: React.FC<{ className?: string; children: React.ReactNode; zoomable: boolean }> = ({ className, children, zoomable }) => {
    const code = String(children).replace(/\n$/, '');
    const { language, filename } = parseCodeBlockMeta(className);

    if (language === 'mermaid') {
        return <MermaidDiagram chart={code} zoomable={zoomable} />;
    }

    if (['plantuml', 'puml', 'uml'].includes(language)) {
        return <PlantUmlDiagram source={code} zoomable={zoomable} />;
    }

    if (['math', 'katex'].includes(language)) {
        return <KatexBlock expression={code} />;
    }

    const delimitedTable = DELIMITED_TABLE_LANGUAGES[language];
    if (delimitedTable) {
        return (
            <DelimitedTable
                code={code}
                delimiter={delimitedTable.delimiter}
                hasHeader={delimitedTable.hasHeader}
                fallback={<PlainCode code={code} language={language} filename={filename} />}
            />
        );
    }

    return <PlainCode code={code} language={language} filename={filename} />;
};

export default CodeBlock;
