import React, { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Code2, Columns2, Copy, Download, Eye, Maximize2, Monitor, Play, Smartphone, Square, Tablet, X } from 'lucide-react';
import SandboxFrame from './ui/SandboxFrame';
import { copyTextToClipboard } from './ui/clipboard';
import type { SimulationRef } from './chatTypes';
import { useSimulationHtml } from './useSimulationHtml';
import { useChatHost } from './chatHost';
import { CodeBlock } from './CodeBlock';
import { useChatModalLayer } from './ui/modalLayer';
import { markRun, wasRun } from './simulationReviewed';
import { ChatPortal } from './chatLayer';
import { controls } from './chatControls';
import styles from './SimulationCard.module.css';

interface SimulationCardProps {
    simulation: SimulationRef;
}

/**
 * A simulation the model wrote (the removed `create_simulation`, in an old
 * conversation; chat-simulation-tool-removed-2026-12-11.md), or a design where the
 * chat has no design area: its title, a button that runs it, and its source.
 *
 * The page is the model's, written from whatever it had read, so nothing
 * runs until the button is pressed, and the first time it is shown, its code is
 * open above the button (`simulationReviewed.ts`): the reader runs what they
 * could read. It runs in `simulation-frame.html`: a sandbox with an opaque
 * origin (no session, no storage of the app's) under a policy that loads
 * only the scripts, styles, fonts and pictures of https: addresses and opens no
 * connection of its own kind (html-external-scripts-2026-12-11.md), held by
 * `simulation-host.html`, whose policy keeps the frame from being sent to
 * another address. Such an address, and WebRTC in a browser without
 * `webrtc 'block'` (the policy file says), can carry what the page holds out,
 * which is why the code is shown first.
 * The two pages are the package's (`assets/`) and the app serves them; where
 * it does is `ChatHost.simulationPage`, which has no default: without it the
 * card says the app cannot run simulations and still shows the source
 * (chat-features-2026-10-22.md M).
 */
type ViewportMode = 'desktop' | 'tablet' | 'mobile';
type CanvasViewMode = 'preview' | 'split' | 'code';

const VIEWPORT_CLASSES: Record<ViewportMode, string> = {
    desktop: '',
    tablet: `${styles.expandedFrameConstrained} ${styles.expandedFrameTablet}`,
    mobile: `${styles.expandedFrameConstrained} ${styles.expandedFrameMobile}`,
};

function sanitizeDownloadName(title: string): string {
    const cleaned = Array.from(title, (ch) => (ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f ? '-' : ch))
        .join('')
        .replace(/[\\/:*?"<>|\s]+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 64);
    return `${cleaned || 'design'}.html`;
}

function triggerHtmlDownload(title: string, html: string): void {
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = sanitizeDownloadName(title);
    link.rel = 'noopener';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

const SimulationCard: React.FC<SimulationCardProps> = ({ simulation }) => {
    const { t } = useTranslation();
    const { simulationPage } = useChatHost();
    const [expanded, setExpanded] = useState(false);
    const [viewport, setViewport] = useState<ViewportMode>('desktop');
    const [canvasView, setCanvasView] = useState<CanvasViewMode>('preview');
    const [copiedId, setCopiedId] = useState(false);
    const titleId = useId();

    const handleCopyId = () => {
        void copyTextToClipboard(`chat:${simulation.id}`).then((ok) => {
            if (!ok) return;
            setCopiedId(true);
            window.setTimeout(() => setCopiedId(false), 1500);
        });
    };
    const { layerRef, onKeyDown } = useChatModalLayer<HTMLDivElement>(() => setExpanded(false));
    const [reviewed] = useState(() => wasRun(simulation.id));
    const [running, setRunning] = useState(false);
    // The code is open the first time: what is about to run is there to be read.
    const [showSource, setShowSource] = useState(() => !reviewed);
    const page = useSimulationHtml(simulation.id, running || showSource);
    return (
        <div className={styles.card}>
            <div className={styles.header}>
                <span className={styles.title}>{simulation.title}</span>
                <span className={styles.size}>{t('chat.simulation.size', { size: (simulation.size / 1024).toFixed(1) })}</span>
            </div>
            <p className={styles.note}>{simulationPage === undefined ? t('chat.simulation.unavailable') : reviewed ? t('chat.simulation.note') : t('chat.simulation.firstRun')}</p>
            <div className={styles.actions}>
                {simulationPage !== undefined && (
                    <button
                        type="button"
                        className={`${controls.secondaryAction} ${styles.action}`}
                        aria-pressed={running}
                        onClick={() => {
                            if (!running) markRun(simulation.id);
                            setRunning((on) => !on);
                        }}
                    >
                        {running ? <Square size={13} /> : <Play size={13} />}
                        {running ? t('chat.simulation.stop') : t('chat.simulation.run')}
                    </button>
                )}
                <button
                    type="button"
                    className={`${controls.secondaryAction} ${styles.action}`}
                    aria-expanded={showSource}
                    onClick={() => setShowSource((on) => !on)}
                >
                    <Code2 size={13} />
                    {showSource ? t('chat.simulation.hideSource') : t('chat.simulation.showSource')}
                </button>
                {running && (
                    <button type="button" className={`${controls.secondaryAction} ${styles.action}`} onClick={() => setExpanded(true)}>
                        <Maximize2 size={13} />
                        {t('chat.simulation.expand')}
                    </button>
                )}
                {page.status === 'ready' && (
                    <button
                        type="button"
                        className={`${controls.secondaryAction} ${styles.action}`}
                        onClick={() => triggerHtmlDownload(simulation.title, page.html)}
                    >
                        <Download size={13} />
                        {t('chat.simulation.download')}
                    </button>
                )}
                <button
                    type="button"
                    className={`${controls.secondaryAction} ${styles.action}`}
                    onClick={handleCopyId}
                >
                    {copiedId ? <Check size={13} /> : <Copy size={13} />}
                    {copiedId ? t('chat.simulation.copiedId') : t('chat.simulation.copyId')}
                </button>
            </div>
            {page.status === 'error' && <p className={styles.error} role="status">{t('chat.simulation.unreadable')}</p>}
            {simulationPage !== undefined && running && page.status === 'ready' && !expanded && (
                <SandboxFrame
                    src={simulationPage}
                    html={page.html}
                    title={simulation.title}
                    className={styles.frame}
                />
            )}
            {showSource && page.status === 'ready' && <CodeBlock kind="source" spaced>{page.html}</CodeBlock>}
            {simulationPage !== undefined && running && expanded && page.status === 'ready' && (
                <ChatPortal>
                    <div data-chat-backdrop="" className={`${controls.modalBackdrop} ${styles.overlay}`}>
                        <div ref={layerRef} onKeyDown={onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} className={styles.expanded}>
                            <div className={styles.expandedHeader}>
                                <h3 id={titleId} className={styles.expandedTitle}>{simulation.title}</h3>
                                <div className={styles.expandedControls}>
                                    {canvasView !== 'code' && (
                                        <div className={styles.segmented} role="group" aria-label="Viewport">
                                            <button type="button" className={styles.segmentButton} aria-pressed={viewport === 'desktop'} onClick={() => setViewport('desktop')}>
                                                <Monitor size={13} />
                                                {t('chat.simulation.viewportDesktop')}
                                            </button>
                                            <button type="button" className={styles.segmentButton} aria-pressed={viewport === 'tablet'} onClick={() => setViewport('tablet')}>
                                                <Tablet size={13} />
                                                {t('chat.simulation.viewportTablet')}
                                            </button>
                                            <button type="button" className={styles.segmentButton} aria-pressed={viewport === 'mobile'} onClick={() => setViewport('mobile')}>
                                                <Smartphone size={13} />
                                                {t('chat.simulation.viewportMobile')}
                                            </button>
                                        </div>
                                    )}
                                    <div className={styles.segmented} role="group" aria-label="View">
                                        <button type="button" className={styles.segmentButton} aria-pressed={canvasView === 'preview'} onClick={() => setCanvasView('preview')}>
                                            <Eye size={13} />
                                            {t('chat.simulation.viewPreview')}
                                        </button>
                                        <button type="button" className={styles.segmentButton} aria-pressed={canvasView === 'split'} onClick={() => setCanvasView('split')}>
                                            <Columns2 size={13} />
                                            {t('chat.simulation.viewSplit')}
                                        </button>
                                        <button type="button" className={styles.segmentButton} aria-pressed={canvasView === 'code'} onClick={() => setCanvasView('code')}>
                                            <Code2 size={13} />
                                            {t('chat.simulation.viewCode')}
                                        </button>
                                    </div>
                                    <button
                                        type="button"
                                        className={`${controls.secondaryAction} ${styles.action}`}
                                        onClick={() => triggerHtmlDownload(simulation.title, page.html)}
                                    >
                                        <Download size={13} />
                                        {t('chat.simulation.download')}
                                    </button>
                                    <button type="button" className={controls.iconButton} onClick={() => setExpanded(false)} aria-label={t('chat.simulation.collapse')} title={t('chat.simulation.collapse')}>
                                        <X size={20} />
                                    </button>
                                </div>
                            </div>
                            <div className={`${styles.expandedBody} ${canvasView === 'split' ? styles.expandedBodySplit : ''}`}>
                                {canvasView !== 'code' && (
                                    <div className={styles.expandedStage}>
                                        <SandboxFrame
                                            src={simulationPage}
                                            html={page.html}
                                            title={simulation.title}
                                            className={`${styles.expandedFrame} ${VIEWPORT_CLASSES[viewport]}`.trim()}
                                        />
                                    </div>
                                )}
                                {canvasView !== 'preview' && (
                                    <div className={styles.expandedCodePane}>
                                        <CodeBlock kind="source">{page.html}</CodeBlock>
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                </ChatPortal>
            )}
        </div>
    );
};

export default SimulationCard;
