import React from 'react';
import Editor from '@monaco-editor/react';
// Before any <Editor>: Monaco from this build, not a CDN.
import '../../../../lib/monacoLoader';
import { useTranslation } from 'react-i18next';
import GrowiMarkdownPreview from '../../../Markdown/GrowiMarkdownPreview';
import { createAssetResolver } from '../Common/siblings';
import StatusPane from '../../../common/StatusPane';
import { useFileUrls } from '../Common/ShareContext';
import { PAPER } from '../Common/viewerPalette';
import { apiFetch } from '../../../../lib/api';
import { withOfflinePolicy } from '../../../../utils/offlineSrcDoc';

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
    const { contentUrl, shareToken: activeShareToken } = useFileUrls({ shareToken, shareSubPath });
    // A markdown cell writes `![](img/plot.png)` relative to the notebook.
    const resolveAssetUrl = React.useMemo(
        () => createAssetResolver({ baseFileUuid: fileUuid, shareToken: activeShareToken }),
        [fileUuid, activeShareToken]
    );
    const [data, setData] = React.useState<IpynbData | null>(null);
    const [loading, setLoading] = React.useState(true);
    const [error, setError] = React.useState<string | null>(null);

    React.useEffect(() => {
        const fetchContent = async () => {
            try {
                const response = await apiFetch(contentUrl(fileUuid));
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

    // The wait and the failure are the application speaking about its own
    // fetch, not the notebook, so they stay on the ordinary chrome pane and
    // follow the theme - only the page below is pinned light.
    if (loading) {
        return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    }

    if (error) {
        return <StatusPane tone="error">{t('common.error')}: {error}</StatusPane>;
    }

    if (!data || !data.cells) return null;

    // A notebook is a printed page: white paper, dark ink, whatever the app
    // chrome around it is set to. Rather than write out a second light palette
    // here, the page carries `data-theme="light"`, which makes every token
    // below it - `.vw-paper`'s own paper and ink, the cell frames, the output
    // blocks - resolve to its light value. The markdown cells are told the same
    // thing explicitly through `variant="light"`, because GrowiMarkdownPreview
    // chooses its highlight and mermaid palettes in JS, where a CSS island is
    // invisible.
    return (
        <div className="vw-paper vw-scroll h-full overflow-auto" data-theme="light">
            <div className="vw-paper-column">
                {data.cells.map((cell, idx) => (
                    <NotebookCell key={idx} cell={cell} resolveAssetUrl={resolveAssetUrl} />
                ))}
            </div>
        </div>
    );
};

const NotebookCell: React.FC<{
    cell: IpynbCell;
    resolveAssetUrl: (reference: string) => string;
}> = ({ cell, resolveAssetUrl }) => {
    const source = Array.isArray(cell.source) ? cell.source.join('') : cell.source;

    if (cell.cell_type === 'markdown') {
        return (
            <div style={{ marginBottom: 'var(--space-8)', padding: 'var(--space-4) var(--space-11)' }}>
                <GrowiMarkdownPreview content={source} variant="light" resolveAssetUrl={resolveAssetUrl} />
            </div>
        );
    }

    if (cell.cell_type === 'code') {
        return (
            <div style={{ marginBottom: 'var(--space-8)' }}>
                <div className="flex" style={{ gap: 'var(--space-4)' }}>
                    {/* The execution-count gutter is chrome rather than part of the
                        page, so it takes `--text-muted` and not a literal. It still
                        resolves to the light value, because it sits inside the page's
                        light island - which is what it should be doing standing next
                        to white paper. */}
                    <div className="text-muted" style={{ width: '40px', fontSize: 'var(--text-2)', textAlign: 'right', paddingTop: 'var(--space-4)', fontFamily: 'monospace' }}>
                        In [{cell.execution_count || ' '}]
                    </div>
                    <div style={{ flex: 1, borderRadius: 'var(--radius-1)', overflow: 'hidden', border: '1px solid var(--border-color)', background: 'var(--code-bg)' }}>
                        <Editor
                            height={`${Math.max(1, source.split('\n').length) * 20 + 20}px`}
                            language="python"
                            // Monaco paints its own ground and cannot read a custom property, so
                            // it is pinned to the light theme the way the page around it is. This
                            // is the one place the notebook's light island has to be restated.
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
                    <div style={{ marginLeft: 'var(--space-11)', marginTop: 'var(--space-4)' }}>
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
    // The page inside the frame is written with PAPER's plain strings, not with
    // the tokens: custom properties do not cross a document boundary, so
    // `var(--text-primary)` resolves to nothing in here however the sandbox is
    // configured. PAPER carries the light theme's values token by token, which
    // is what keeps this page in step with the `data-theme="light"` island it
    // is embedded in.
    // Nothing in it is fetched from the network (SC-67). The frame keeps
    // this origin (to measure its height), so an `<img>` in the output would
    // otherwise reach the app's own API with the reader's session too.
    const srcDoc = withOfflinePolicy(`<!DOCTYPE html><html><head><meta charset="utf-8"><style>body{margin:0;padding:2px 0;font-family:system-ui,sans-serif;font-size:13px;color:${PAPER.ink};background:${PAPER.bg};}table{border-collapse:collapse;}img{max-width:100%;}</style></head><body>${html}</body></html>`);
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
            className="vw-paper-frame"
            title="notebook-output"
            sandbox="allow-same-origin"
            srcDoc={srcDoc}
            onLoad={handleLoad}
            style={{ height: height ? `${height + 4}px` : '60px', margin: 'var(--space-4) 0' }}
        />
    );
};

const NotebookOutput: React.FC<{ output: any }> = ({ output }) => {
    const outputType = output.output_type;

    if (outputType === 'stream') {
        const text = Array.isArray(output.text) ? output.text.join('') : output.text;
        return (
            <pre className="vw-code" style={{ margin: 0, padding: 'var(--space-4)', background: 'var(--bg-inset)', whiteSpace: 'pre-wrap', borderLeft: '3px solid var(--border-color)' }}>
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
            return <img src={src} style={{ maxWidth: '100%', margin: 'var(--space-4) 0' }} alt="output" />;
        }

        if (data['image/jpeg']) {
            const src = `data:image/jpeg;base64,${data['image/jpeg']}`;
            return <img src={src} style={{ maxWidth: '100%', margin: 'var(--space-4) 0' }} alt="output" />;
        }

        if (data['text/plain']) {
            const text = Array.isArray(data['text/plain']) ? data['text/plain'].join('') : data['text/plain'];
            return (
                <pre className="vw-code" style={{ margin: 0, padding: 'var(--space-4)', whiteSpace: 'pre-wrap' }}>
                    {text}
                </pre>
            );
        }
    }

    if (outputType === 'error') {
        const traceback = output.traceback ? output.traceback.join('\n') : '';
        // The red is ours, not the file's: an `.ipynb` records the traceback as
        // plain text and says nothing about how to colour it, so this is the
        // viewer reporting a failure and takes the danger tokens. The inline
        // colour deliberately outranks `.vw-code`'s `--syntax-plain` ink.
        return (
            <pre className="vw-code" style={{ margin: 0, padding: 'var(--space-4)', background: 'var(--danger-soft)', color: 'var(--danger)', whiteSpace: 'pre-wrap', borderLeft: '3px solid var(--danger-border)' }}>
                {traceback}
            </pre>
        );
    }

    return null;
};

export default IpynbPreview;
