import React, { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CloudOff, Maximize2 } from 'lucide-react';
import { encode as encodePlantUml } from 'plantuml-encoder';
import { ChatHostContext, type PlantUmlServer } from '../../chatHost';
import MediaLightbox from '../MediaLightbox';
import ZoomableImage from '../ZoomableImage';
import { ChatThemeContext } from '../chatTheme';
import { withoutDisallowedSvgResources } from './imagePolicy';
import { ImageSrcPolicyContext } from './markdownContext';
import { holdMermaidFrame, renderMermaid } from './mermaidFrameClient';
import { sanitizeMermaidSvg } from './mermaidSvg';
import { mermaidThemeVariables } from './mermaidTheme';

/**
 * How long a chart must stay unchanged before it is drawn. The chat re-renders
 * on every streamed token; each half-written chart is a parse error, and
 * drawing them all is wasted work.
 */
const MERMAID_SETTLE_MS = 250;

/** The longest chart that is sent to the frame: mermaid lays it out on the thread of a page the chat does not own, for as long as it takes. */
export const MAX_MERMAID_CHARS = 100_000;

/**
 * A Mermaid chart, laid out by the host's frame (mermaidFrameClient.ts) in the chat's colours (mermaidTheme.ts) and
 * drawn as the SVG text that comes back, **after the chat has cleaned it**: the frame's answer is a page's, not
 * something this code made, so it is cleaned of what can run (`sanitizeMermaidSvg`) and of references to anywhere
 * the image policy refuses (`withoutDisallowedSvgResources`), and only that markup is drawn, in the page and
 * in the lightbox alike.
 */
export const MermaidDiagram: React.FC<{ chart: string; zoomable: boolean }> = ({ chart, zoomable }) => {
    const { t } = useTranslation();
    const allowImageSrc = useContext(ImageSrcPolicyContext);
    // The colours are the chat's as they are where the chart is drawn: redrawn when the chat's theme changes.
    const theme = useContext(ChatThemeContext);
    const boxRef = useRef<HTMLDivElement>(null);
    const [svg, setSvg] = useState('');
    const [enlarged, setEnlarged] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const tooLong = chart.length > MAX_MERMAID_CHARS;

    // The page's one frame lives while a chart is on the page: the last one to go takes it, and its listener, away.
    useEffect(() => holdMermaidFrame(), []);

    useEffect(() => {
        if (tooLong) return undefined;
        let cancelled = false;

        const render = async () => {
            try {
                const box = boxRef.current;
                // Laid out in a sandboxed frame, not in this window: mermaid
                // fetches a node's `img` while it lays out, ahead of any policy
                // on the finished SVG (mermaidFrameClient.ts).
                const svgText = await renderMermaid(chart, box ? mermaidThemeVariables(box) : {});
                if (!cancelled) {
                    // `A@{ img: "https://..." }` and a `style` line can name a
                    // URL, and the picture goes into the page's own DOM. The frame
                    // draws with img-src data: blob:, so a node's image of this
                    // origin does not get this far; the policy stays as the second
                    // layer. Without one nothing outside the document is kept.
                    setSvg(withoutDisallowedSvgResources(sanitizeMermaidSvg(svgText), allowImageSrc ?? (() => false)));
                    setError(null);
                }
            } catch (err) {
                if (!cancelled) {
                    setSvg('');
                    setError(err instanceof Error ? err.message : String(err));
                }
            }
        };

        // The previous picture (or error) stays until the new one is ready, so
        // a chart being streamed in does not flash back to the loading line.
        const timer = window.setTimeout(() => void render(), MERMAID_SETTLE_MS);

        return () => {
            cancelled = true;
            window.clearTimeout(timer);
        };
    }, [allowImageSrc, chart, theme, tooLong]);

    if (tooLong || error) {
        return (
            <div ref={boxRef} className="chat-md-mermaid-error">
                <div className="chat-md-mermaid-error-title">{t('chat.ui.markdown.mermaidError')}</div>
                <pre><code>{chart}</code></pre>
                {error && <div className="chat-md-mermaid-error-message">{error}</div>}
            </div>
        );
    }

    if (!svg) {
        return <div ref={boxRef} className="chat-md-mermaid-loading">{t('chat.ui.markdown.mermaidLoading')}</div>;
    }

    if (!zoomable) {
        return (
            <div
                ref={boxRef}
                className="chat-md-mermaid"
                dangerouslySetInnerHTML={{ __html: svg }}
            />
        );
    }

    const label = t('chat.ui.markdown.mermaidAlt');
    return (
        <div className="chat-md-zoomable">
            {/* pointer-only: a tap anywhere on the chart; the corner button is
                the same action for the keyboard. A drag that selected text is
                not a tap. */}
            <div
                ref={boxRef}
                className="chat-md-mermaid"
                onClick={() => {
                    if (window.getSelection()?.toString()) return;
                    setEnlarged(true);
                }}
                dangerouslySetInnerHTML={{ __html: svg }}
            />
            <button
                type="button"
                className="chat-md-zoom"
                onClick={() => setEnlarged(true)}
                title={t('chat.ui.media.enlarge')}
                aria-label={`${t('chat.ui.media.enlarge')}: ${label}`}
            >
                <Maximize2 size={14} />
            </button>
            {enlarged && <MediaLightbox media={{ kind: 'svg', markup: svg, label }} onClose={() => setEnlarged(false)} />}
        </div>
    );
};

/** The PlantUML server of an app that gave none: nothing the document says is sent anywhere. */
const NO_PLANTUML_SERVER: PlantUmlServer = { status: 'unavailable', reason: 'unconfigured' };

// The encoded diagram is appended straight onto this, so it must end in `/`.
const withTrailingSlash = (url: string) => (url.endsWith('/') ? url : `${url}/`);

const normalizePlantUmlSource = (source: string) => {
    if (/@start[a-z0-9_]*\b/i.test(source)) {
        return source;
    }

    return `@startuml\n${source}\n@enduml`;
};

/** Why a diagram's service cannot be called: the notice in its place (turned off, or no address). */
const DiagramNotice: React.FC<{ serviceName: string; reason: 'disabled' | 'unconfigured' }> = ({ serviceName, reason }) => {
    const { t } = useTranslation();
    return (
        <div role="status" className="chat-md-service-notice">
            <CloudOff size={20} aria-hidden />
            <div className="chat-md-service-notice-title">{t('chat.ui.externalService.unavailableTitle', { service: serviceName })}</div>
            <div className="chat-md-service-notice-body">
                {reason === 'disabled' ? t('chat.ui.externalService.disabledBody') : t('chat.ui.externalService.unconfiguredBody')}
            </div>
        </div>
    );
};

/**
 * A PlantUML diagram. PlantUML is drawn by a server, and the diagram's text is its address, so **the app says
 * which server there is** (`ChatHost.plantUmlServer`) and the chat draws nothing without one: the reader gets
 * the notice and the source. With one, the address is still held to the image policy before the picture
 * loads by itself (a server of another origin is a link the reader opens, SR-6).
 */
export const PlantUmlDiagram: React.FC<{ source: string; zoomable: boolean }> = ({ source, zoomable }) => {
    const { t } = useTranslation();
    const allowImageSrc = useContext(ImageSrcPolicyContext);
    const [failedUrl, setFailedUrl] = useState<string | null>(null);
    const server = useContext(ChatHostContext)?.plantUmlServer ?? NO_PLANTUML_SERVER;
    const serverUrl = server.status === 'ready' ? withTrailingSlash(server.url) : null;

    const rendered = useMemo(() => {
        if (!serverUrl) return { url: '', error: null };
        try {
            const encoded = encodePlantUml(normalizePlantUmlSource(source));
            return {
                url: `${serverUrl}${encoded}`,
                error: null,
            };
        } catch (err) {
            return {
                url: '',
                error: err instanceof Error ? err.message : String(err),
            };
        }
    }, [source, serverUrl]);
    const imageError = rendered.url !== '' && failedUrl === rendered.url;
    // The diagram's source is the URL: drawing it sends what the document
    // says to that server.
    const imageRefused = rendered.url !== '' && (allowImageSrc === null || !allowImageSrc(rendered.url));

    if (server.status === 'loading') return null;

    if (server.status === 'unavailable') {
        return (
            <div className="chat-md-plantuml-error">
                <DiagramNotice serviceName={t('chat.ui.externalService.services.plantuml')} reason={server.reason} />
                <pre><code>{source}</code></pre>
            </div>
        );
    }

    if (rendered.error || imageError) {
        return (
            <div className="chat-md-plantuml-error">
                <div className="chat-md-plantuml-error-title">{t('chat.ui.markdown.plantUmlError')}</div>
                <pre><code>{source}</code></pre>
                {rendered.error && <div className="chat-md-plantuml-error-message">{rendered.error}</div>}
                {rendered.url && (
                    <a href={rendered.url} target="_blank" rel="noopener noreferrer">
                        {t('chat.ui.markdown.openPlantUml')}
                    </a>
                )}
            </div>
        );
    }

    if (imageRefused) {
        return (
            <div className="chat-md-plantuml-error">
                <div className="chat-md-plantuml-error-title">{t('chat.ui.markdown.plantUmlExternal')}</div>
                <pre><code>{source}</code></pre>
                <a href={rendered.url} target="_blank" rel="noopener noreferrer">
                    {t('chat.ui.markdown.openPlantUml')}
                </a>
            </div>
        );
    }

    if (zoomable) {
        return (
            <figure className="chat-md-plantuml">
                <ZoomableImage src={rendered.url} alt={t('chat.ui.markdown.plantUmlAlt')} loading="lazy" onError={() => setFailedUrl(rendered.url)} />
            </figure>
        );
    }

    return (
        <figure className="chat-md-plantuml">
            <img
                src={rendered.url}
                alt={t('chat.ui.markdown.plantUmlAlt')}
                loading="lazy"
                onError={() => setFailedUrl(rendered.url)}
            />
        </figure>
    );
};
