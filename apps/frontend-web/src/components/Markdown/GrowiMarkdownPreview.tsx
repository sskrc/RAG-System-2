import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import type { Options as RehypeSanitizeOptions } from 'rehype-sanitize';
import katex from 'katex';
import { Check, Copy } from 'lucide-react';
import { encode as encodePlantUml } from 'plantuml-encoder';
import { copyTextToClipboard } from '../../utils/clipboard';
import 'katex/dist/katex.min.css';

type MarkdownVariant = 'light' | 'dark';

interface GrowiMarkdownPreviewProps {
    content: string;
    variant?: MarkdownVariant;
    className?: string;
}

interface MermaidDiagramProps {
    chart: string;
    variant: MarkdownVariant;
}

interface PlantUmlDiagramProps {
    source: string;
}

const DEFAULT_PLANTUML_SERVER_URL = 'https://www.plantuml.com/plantuml/svg/';

const bootstrapClassNamePattern = /^(?:accordion(?:-.+)?|alert(?:-.+)?|badge|breadcrumb(?:-.+)?|btn(?:-.+)?|card(?:-.+)?|clearfix|collapse(?:-.+)?|container(?:-.+)?|dropdown(?:-.+)?|figure(?:-.+)?|font-monospace|form(?:-.+)?|grid|hstack|input-group(?:-.+)?|lead|link(?:-.+)?|list-group(?:-.+)?|modal(?:-.+)?|nav(?:-.+)?|navbar(?:-.+)?|object-fit(?:-.+)?|offcanvas(?:-.+)?|opacity-.+|overflow(?:-.+)?|pagination(?:-.+)?|pe-.+|popover(?:-.+)?|position(?:-.+)?|progress(?:-.+)?|ps-.+|ratio(?:-.+)?|row(?:-.+)?|row-cols(?:-.+)?|shadow(?:-.+)?|spinner(?:-.+)?|stretched-link|table(?:-.+)?|text(?:-.+)?|toast(?:-.+)?|tooltip(?:-.+)?|translate-middle(?:-.+)?|user-select-.+|visually-hidden(?:-.+)?|vr|vstack|z-.+|[mp][trblxyse]?-(?:auto|0|1|2|3|4|5)|align-(?:content|items|self)(?:-.+)?|bg(?:-.+)?|border(?:-.+)?|bottom-\d+|col(?:-.+)?|d(?:-.+)?|end-\d+|flex(?:-.+)?|float(?:-.+)?|fs-\d|fst-.+|fw-.+|gap-(?:0|1|2|3|4|5)|h-(?:25|50|75|100|auto)|justify-content(?:-.+)?|lh-.+|m[wh]-100|min-v[hw]-100|rounded(?:-.+)?|start-\d+|task-list-item|contains-task-list|footnotes|sr-only|top-\d+|v[hw]-100|w-(?:25|50|75|100|auto))$/;

const sanitizeSchema: RehypeSanitizeOptions = {
    ...defaultSchema,
    tagNames: Array.from(new Set([
        ...(defaultSchema.tagNames || []),
        'button',
        'figcaption',
        'figure',
        'mark',
        'small',
    ])),
    attributes: {
        ...defaultSchema.attributes,
        '*': [
            ...(defaultSchema.attributes?.['*'] || []),
            'data*',
            'role',
            ['className', bootstrapClassNamePattern],
        ],
        a: [
            ...(defaultSchema.attributes?.a || []),
            ['target', '_blank', '_self', '_parent', '_top'],
            ['rel', 'noopener', 'noreferrer', 'nofollow', 'ugc'],
        ],
        button: [
            'ariaDescribedBy',
            'ariaLabel',
            'ariaLabelledBy',
            ['disabled', true],
            ['type', 'button', 'submit', 'reset'],
        ],
        img: [
            ...(defaultSchema.attributes?.img || []),
            'loading',
        ],
    },
    protocols: {
        ...defaultSchema.protocols,
        href: Array.from(new Set([...(defaultSchema.protocols?.href || []), 'tel'])),
    },
};

const getCodeLanguage = (className?: string) => {
    const match = /language-([^\s]+)/.exec(className || '');
    return match?.[1]?.toLowerCase() || '';
};

const getPlantUmlServerUrl = () => {
    const rawUrl = import.meta.env.VITE_PLANTUML_SERVER_URL || DEFAULT_PLANTUML_SERVER_URL;
    return rawUrl.endsWith('/') ? rawUrl : `${rawUrl}/`;
};

const normalizePlantUmlSource = (source: string) => {
    if (/@start[a-z0-9_]*\b/i.test(source)) {
        return source;
    }

    return `@startuml\n${source}\n@enduml`;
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
            className="growi-md-code-copy"
            aria-label={t('chat.copyCode')}
            title={t('chat.copyCode')}
        >
            {copied ? <Check size={12} /> : <Copy size={12} />}
        </button>
    );
};

const MermaidDiagram: React.FC<MermaidDiagramProps> = ({ chart, variant }) => {
    const { t } = useTranslation();
    const [svg, setSvg] = useState('');
    const [error, setError] = useState<string | null>(null);
    const idRef = useRef(`mermaid-${Math.random().toString(36).slice(2)}`);

    useEffect(() => {
        let cancelled = false;

        const render = async () => {
            try {
                setError(null);
                const { default: mermaid } = await import('mermaid');
                mermaid.initialize({
                    startOnLoad: false,
                    theme: variant === 'light' ? 'default' : 'dark',
                    securityLevel: 'strict',
                    flowchart: { htmlLabels: false },
                    sequence: { useMaxWidth: true },
                    gantt: { useMaxWidth: true },
                });
                const renderId = `${idRef.current}-${Date.now()}`;
                const result = await mermaid.render(renderId, chart);
                if (!cancelled) {
                    setSvg(result.svg);
                }
            } catch (err) {
                if (!cancelled) {
                    setSvg('');
                    setError(err instanceof Error ? err.message : String(err));
                }
            }
        };

        render();

        return () => {
            cancelled = true;
        };
    }, [chart, variant]);

    if (error) {
        return (
            <div className="growi-md-mermaid-error">
                <div className="growi-md-mermaid-error-title">{t('preview.markdown.mermaidError')}</div>
                <pre><code>{chart}</code></pre>
                <div className="growi-md-mermaid-error-message">{error}</div>
            </div>
        );
    }

    if (!svg) {
        return <div className="growi-md-mermaid-loading">{t('preview.markdown.mermaidLoading')}</div>;
    }

    return (
        <div
            className="growi-md-mermaid"
            dangerouslySetInnerHTML={{ __html: svg }}
        />
    );
};

const PlantUmlDiagram: React.FC<PlantUmlDiagramProps> = ({ source }) => {
    const { t } = useTranslation();
    const [failedUrl, setFailedUrl] = useState<string | null>(null);
    const rendered = useMemo(() => {
        try {
            const encoded = encodePlantUml(normalizePlantUmlSource(source));
            return {
                url: `${getPlantUmlServerUrl()}${encoded}`,
                error: null,
            };
        } catch (err) {
            return {
                url: '',
                error: err instanceof Error ? err.message : String(err),
            };
        }
    }, [source]);
    const imageError = rendered.url !== '' && failedUrl === rendered.url;

    if (rendered.error || imageError) {
        return (
            <div className="growi-md-plantuml-error">
                <div className="growi-md-plantuml-error-title">{t('preview.markdown.plantUmlError')}</div>
                <pre><code>{source}</code></pre>
                {rendered.error && <div className="growi-md-plantuml-error-message">{rendered.error}</div>}
                {rendered.url && (
                    <a href={rendered.url} target="_blank" rel="noopener noreferrer">
                        {t('preview.markdown.openPlantUml')}
                    </a>
                )}
            </div>
        );
    }

    return (
        <figure className="growi-md-plantuml">
            <img
                src={rendered.url}
                alt={t('preview.markdown.plantUmlAlt')}
                loading="lazy"
                onError={() => setFailedUrl(rendered.url)}
            />
        </figure>
    );
};

const KatexBlock: React.FC<{ expression: string }> = ({ expression }) => {
    const rendered = useMemo(() => {
        try {
            return {
                html: katex.renderToString(expression, {
                    displayMode: true,
                    throwOnError: false,
                    trust: false,
                }),
                error: null,
            };
        } catch (err) {
            return {
                html: '',
                error: err instanceof Error ? err.message : String(err),
            };
        }
    }, [expression]);

    if (rendered.error) {
        return (
            <pre className="growi-md-katex-error">
                <code>{expression}</code>
            </pre>
        );
    }

    return (
        <div
            className="growi-md-katex-block"
            dangerouslySetInnerHTML={{ __html: rendered.html }}
        />
    );
};

const CodeBlock: React.FC<{ className?: string; children: React.ReactNode; variant: MarkdownVariant }> = ({ className, children, variant }) => {
    const code = String(children).replace(/\n$/, '');
    const language = getCodeLanguage(className);
    const isSingleLine = !code.includes('\n');

    if (language === 'mermaid') {
        return <MermaidDiagram chart={code} variant={variant} />;
    }

    if (['plantuml', 'puml', 'uml'].includes(language)) {
        return <PlantUmlDiagram source={code} />;
    }

    if (['math', 'katex'].includes(language)) {
        return <KatexBlock expression={code} />;
    }

    return (
        <div className={`growi-md-code-block${isSingleLine ? ' growi-md-code-block--single-line' : ' growi-md-code-block--multi-line'}`}>
            {language && <div className="growi-md-code-language">{language}</div>}
            <CodeBlockCopyButton code={code} />
            <pre>
                <code className={className}>{code}</code>
            </pre>
        </div>
    );
};

const GrowiMarkdownPreview: React.FC<GrowiMarkdownPreviewProps> = ({ content, variant = 'dark', className }) => {
    return (
        <div className={`markdown-content growi-markdown growi-markdown-${variant}${className ? ` ${className}` : ''}`}>
            <ReactMarkdown
                remarkPlugins={[remarkGfm, remarkMath]}
                rehypePlugins={[rehypeRaw, [rehypeSanitize, sanitizeSchema], rehypeKatex]}
                components={{
                    pre({ children }) {
                        const child = React.Children.toArray(children)[0] as React.ReactElement | undefined;
                        if (React.isValidElement(child)) {
                            const props = child.props as { className?: string; children?: React.ReactNode; node?: { tagName?: string } };
                            if (props.node?.tagName !== 'code') {
                                return (
                                    <pre>
                                        {children}
                                    </pre>
                                );
                            }

                            return (
                                <CodeBlock className={props.className} variant={variant}>
                                    {props.children}
                                </CodeBlock>
                            );
                        }

                        return (
                            <pre>
                                {children}
                            </pre>
                        );
                    },
                    code({ className, children, ...props }) {
                        return (
                            <code className={className} {...props}>
                                {children}
                            </code>
                        );
                    },
                }}
            >
                {content}
            </ReactMarkdown>
        </div>
    );
};

export default GrowiMarkdownPreview;
