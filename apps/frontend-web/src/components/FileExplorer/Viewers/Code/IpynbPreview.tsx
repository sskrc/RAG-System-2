import React from 'react';
import Editor from '@monaco-editor/react';
import { useTranslation } from 'react-i18next';
import GrowiMarkdownPreview from '../../../Markdown/GrowiMarkdownPreview';
import { useFileUrls } from '../Common/ShareContext';

interface IpynbCell {
    cell_type: 'markdown' | 'code' | 'raw';
    source: string[] | string;
    outputs?: any[];
    execution_count?: number | null;
}

interface IpynbData {
    cells: IpynbCell[];
    metadata: any;
    nbformat: number;
    nbformat_minor: number;
}

interface IpynbPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
}

const IpynbPreview: React.FC<IpynbPreviewProps> = ({ fileUuid, shareToken, shareSubPath }) => {
    const { t } = useTranslation();
    const { contentUrl } = useFileUrls({ shareToken, shareSubPath });
    const [data, setData] = React.useState<IpynbData | null>(null);
    const [loading, setLoading] = React.useState(true);
    const [error, setError] = React.useState<string | null>(null);

    React.useEffect(() => {
        const fetchContent = async () => {
            try {
                const response = await fetch(contentUrl(fileUuid));
                if (!response.ok) throw new Error('Failed to fetch notebook content');
                const json = await response.json();
                setData(json);
            } catch (err: any) {
                setError(err.message);
            } finally {
                setLoading(false);
            }
        };
        fetchContent();
    }, [contentUrl, fileUuid]);

    if (loading) {
        return (
            <div className="h-full flex items-center justify-center text-muted">
                {t('preview.loadingPreview')}
            </div>
        );
    }

    if (error) {
        return (
            <div className="h-full flex items-center justify-center p-4" style={{ color: '#ff4b2b' }}>
                {t('common.error')}: {error}
            </div>
        );
    }

    if (!data || !data.cells) return null;

    return (
        <div className="h-full overflow-auto" style={{ background: '#fff', color: '#313131' }}>
            <div className="max-w-4xl mx-auto" style={{ padding: '40px 20px' }}>
                {data.cells.map((cell, idx) => (
                    <NotebookCell key={idx} cell={cell} />
                ))}
            </div>
        </div>
    );
};

const NotebookCell: React.FC<{ cell: IpynbCell }> = ({ cell }) => {
    const source = Array.isArray(cell.source) ? cell.source.join('') : cell.source;

    if (cell.cell_type === 'markdown') {
        return (
            <div className="ipynb-markdown-cell mb-6" style={{ padding: '8px 48px' }}>
                <GrowiMarkdownPreview content={source} variant="light" />
            </div>
        );
    }

    if (cell.cell_type === 'code') {
        return (
            <div className="ipynb-code-cell" style={{ marginBottom: '24px' }}>
                <div className="flex gap-2">
                    <div className="text-muted" style={{ width: '40px', fontSize: '12px', textAlign: 'right', paddingTop: '10px', fontFamily: 'monospace' }}>
                        In [{cell.execution_count || ' '}]
                    </div>
                    <div style={{ flex: 1, borderRadius: '4px', overflow: 'hidden', border: '1px solid #ddd', background: '#f8f8f8' }}>
                        <Editor
                            height={`${Math.max(1, source.split('\n').length) * 20 + 20}px`}
                            language="python"
                            theme="vs-light"
                            value={source}
                            options={{
                                readOnly: true,
                                glyphMargin: false,
                                folding: false,
                                lineNumbers: 'on',
                                lineDecorationsWidth: 0,
                                lineNumbersMinChars: 0,
                                minimap: { enabled: false },
                                scrollbar: { vertical: 'hidden', horizontal: 'hidden' },
                                overviewRulerBorder: false,
                                hideCursorInOverviewRuler: true,
                                scrollBeyondLastLine: false,
                                automaticLayout: true,
                            }}
                        />
                    </div>
                </div>
                {cell.outputs && cell.outputs.length > 0 && (
                    <div style={{ marginLeft: '48px', marginTop: '8px' }}>
                        {cell.outputs.map((output, oidx) => (
                            <NotebookOutput key={oidx} output={output} />
                        ))}
                    </div>
                )}
            </div>
        );
    }

    return null;
};

// Notebook HTML outputs are untrusted (they come from the .ipynb file, which may
// be shared/uploaded by anyone). Render them in a sandboxed iframe WITHOUT
// `allow-scripts`, so inline scripts and event handlers cannot execute. We keep
// `allow-same-origin` (but not scripts) purely so the parent can read the body
// height and auto-size the frame — with no `allow-scripts` this grants no code
// execution.
const SafeHtmlOutput: React.FC<{ html: string }> = ({ html }) => {
    const iframeRef = React.useRef<HTMLIFrameElement>(null);
    const [height, setHeight] = React.useState(0);
    const srcDoc = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>body{margin:0;padding:2px 0;font-family:system-ui,sans-serif;font-size:13px;color:#222;background:#fff;}table{border-collapse:collapse;}img{max-width:100%;}</style></head><body>${html}</body></html>`;
    const handleLoad = () => {
        try {
            const body = iframeRef.current?.contentDocument?.body;
            if (body) setHeight(body.scrollHeight);
        } catch {
            /* opaque origin / access denied — leave default height */
        }
    };
    return (
        <iframe
            ref={iframeRef}
            title="notebook-output"
            sandbox="allow-same-origin"
            srcDoc={srcDoc}
            onLoad={handleLoad}
            style={{ width: '100%', height: height ? `${height + 4}px` : '60px', border: 'none', margin: '8px 0', background: '#fff' }}
        />
    );
};

const NotebookOutput: React.FC<{ output: any }> = ({ output }) => {
    const outputType = output.output_type;

    if (outputType === 'stream') {
        const text = Array.isArray(output.text) ? output.text.join('') : output.text;
        return (
            <pre style={{ margin: 0, padding: '8px', background: '#f0f0f0', fontSize: '12px', fontFamily: 'monospace', whiteSpace: 'pre-wrap', borderLeft: '3px solid #ddd' }}>
                {text}
            </pre>
        );
    }

    if (outputType === 'execute_result' || outputType === 'display_data') {
        const data = output.data || {};

        if (data['text/html']) {
            const html = Array.isArray(data['text/html']) ? data['text/html'].join('') : data['text/html'];
            return <SafeHtmlOutput html={html} />;
        }

        if (data['image/png']) {
            const src = `data:image/png;base64,${data['image/png']}`;
            return <img src={src} style={{ maxWidth: '100%', margin: '8px 0' }} alt="output" />;
        }

        if (data['image/jpeg']) {
            const src = `data:image/jpeg;base64,${data['image/jpeg']}`;
            return <img src={src} style={{ maxWidth: '100%', margin: '8px 0' }} alt="output" />;
        }

        if (data['text/plain']) {
            const text = Array.isArray(data['text/plain']) ? data['text/plain'].join('') : data['text/plain'];
            return (
                <pre style={{ margin: 0, padding: '8px', fontSize: '12px', fontFamily: 'monospace', whiteSpace: 'pre-wrap' }}>
                    {text}
                </pre>
            );
        }
    }

    if (outputType === 'error') {
        const traceback = output.traceback ? output.traceback.join('\n') : '';
        return (
            <pre style={{ margin: 0, padding: '8px', background: '#fff5f5', color: '#c53030', fontSize: '12px', fontFamily: 'monospace', whiteSpace: 'pre-wrap', borderLeft: '3px solid #fc8181' }}>
                {traceback}
            </pre>
        );
    }

    return null;
};

export default IpynbPreview;
