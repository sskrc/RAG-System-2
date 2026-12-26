/**
 * The timeline of one assistant message: the thinking line, the model's
 * checklist and the tool trace. Each call is one quiet line under the
 * answer's voice: what the model read stays behind the line's toggle, and
 * what the user is meant to see (pictures, files, jobs, cards to approve)
 * is drawn under it (chat-tool-trace-quiet-2026-10-28.md).
 *
 * Split out of `AIChat.tsx` (4,092 lines). Which panels are open is kept
 * here, per message: the row is keyed by its message, so a panel opened in
 * one conversation (or before an edit) does not open another message's panel
 * at the same position. How the jobs stand comes by a context
 * (`JobRowContext`), the approval actions as props.
 */

import React, { useCallback, useContext, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AudioLines, Bot, ChevronDown, ChevronUp, Circle, CircleCheck, CircleDot, CircleX, Code2, CornerDownRight, ExternalLink, FilePen, FileText, FileVideo, FolderInput, Globe, Layers, ListChecks, Loader2, MessageCircleQuestion, Plug, Sparkles, Wrench, type LucideIcon } from 'lucide-react';
import ChatMarkdown from './ui/markdown/ChatMarkdown';
import { useChatPictures } from './chatImagePolicy';
import { safeLink } from './safeLink';
import { useChatTransport } from './chatTransport';
import { useAttachmentUrls, type AttachmentUrl } from './attachmentUrls';
import ZoomableImage from './ui/ZoomableImage';
import SimulationCard from './SimulationCard';
import SimulationOnCanvas from './SimulationOnCanvas';
import { OpenOnCanvasContext } from './chatWorkspace';
import BrowserScreenCard from './BrowserScreenCard';
import { browserScreenOfTrace } from './browserScreens';
import { CodeBlock } from './CodeBlock';
import MessageAttachments from './MessageAttachments';
import type { ChatAttachment, Message, RunCodeFigure, ToolTraceItem } from './chatTypes';
import { drawnSearchImages, generatedFilesOf } from './chatMessages';
import { jobOutputAttachments } from './chatAttachments';
import { JobRowContext } from './useJobRows';
import type { QuestionAnswer } from './operationFollowUp';
import { isQuestionCard } from './askUser';
import { QuestionCard, QuestionOutcome } from './QuestionCard';
import ApprovalCardView from './ApprovalCard';
import { CardTarget, DiffPreview } from './CardBlocks';
import { useOpenPanels } from './openPanels';
import type { ToolClass, ToolJob } from './types/chatTools.generated';
import { StreamedThinking } from './ThinkingPanel';
import { awaitsUser, callEntries, durationText, foldRuns, operationStatus, runSummary, SHOWN_DURATION_MIN_MS, toolInfo, toolLabel, type TimelineEntry } from './traceTimeline';
import { useChatHost, type ChatTools } from './chatHost';
import { useChatReadOnly } from './chatReadOnly';
import { PartScope } from './partScope';
import { controls } from './chatControls';
import styles from './ToolTraceView.module.css';
import { chatHover } from './chatHover';
import type { ChatPlayback } from './chatHost';

/** An approval card's operation, as the server sent it. */
type PendingOperation = NonNullable<ToolTraceItem['pending_operation']>;

/** What a call that starts a job says while it runs (an upscale has its own lines). */
const RUNNING_LABELS: Record<ToolJob, string> = {
    yt_dlp: 'chat.progress.ytdlpRunning',
    conversion: 'chat.progress.ffmpegStarting',
    upscale: 'chat.progress.imageUpscaleStarting',
    generation: 'chat.progress.generationRunning',
    separation: 'chat.progress.separationStarting',
};

/** A finished call's icon, by the kind of tool; a tool outside the table (MCP) is a plug. */
const CLASS_ICONS: Record<ToolClass, LucideIcon> = {
    read: FileText,
    edit_text: FilePen,
    change_files: FolderInput,
    outbound: Wrench,
    web_search: Globe,
    http_request: Globe,
    code: Code2,
    delegate: Bot,
    bookkeeping: ListChecks,
    ask: MessageCircleQuestion,
};

/** A job's icon by its kind, as the transfer widget draws it (JobMonitoringWidget.tsx). */
const JOB_ICONS: Record<string, LucideIcon> = {
    conversion: FileVideo,
    upscale: Sparkles,
    separation: AudioLines,
    dubbing: AudioLines,
};

/** The last part of a path. */
const baseName = (path: string) => path.split('/').filter(Boolean).pop() || path;

/** A call's icon: turning while it runs, a cross when it failed, else the kind of tool. */
const CallIcon: React.FC<{ trace: ToolTraceItem; tools: ChatTools }> = ({ trace, tools }) => {
    if (trace.type === 'tool_start') return <Loader2 size={14} className={`${controls.spin} ${styles.lineIcon}`} />;
    if (trace.type === 'tool_error' || operationStatus(trace) === 'error') {
        return <CircleX size={14} className={`${styles.lineIcon} ${styles.lineIconFailed}`} />;
    }
    const toolClass = toolInfo(trace.tool, tools)?.class;
    const Icon = toolClass ? CLASS_ICONS[toolClass] : Plug;
    return <Icon size={14} className={styles.lineIcon} />;
};

/** A file a generation kept in the conversation, as a message's attachment. */
const generatedAttachment = (file: RunCodeFigure, attachmentUrl: AttachmentUrl): ChatAttachment => ({
    id: file.id,
    kind: file.mime.startsWith('image/') ? 'image' : 'document',
    name: file.name,
    mime: file.mime,
    size: file.size,
    previewUrl: attachmentUrl(file.id),
});

// The model's checklist (`todo_write`), above the tool trace.
export const TodoList: React.FC<{ message: Message }> = ({ message }) => {
    const { t } = useTranslation();
    const todos = message.todos || [];
    if (todos.length === 0) return null;
    const completed = todos.filter((item) => item.status === 'completed').length;
    return (
        <PartScope>
            <div className={styles.todo}>
                <div className={styles.todoTitle}>
                    <ListChecks size={13} />
                    <span>{t('chat.todo.title')}</span>
                    <span className={styles.todoCount}>{completed}/{todos.length}</span>
                </div>
                <ul className={styles.todoList}>
                    {todos.map((item) => (
                        <li key={item.id} className={`${styles.todoItem}${item.status === 'completed' ? ` ${styles.todoItemCompleted}` : item.status === 'cancelled' ? ` ${styles.todoItemCancelled}` : item.status === 'in_progress' ? ` ${styles.todoItemInProgress}` : ''}`}>
                            {item.status === 'completed' ? <CircleCheck size={14} className={`${styles.todoIcon} ${styles.todoIconCompleted}`} />
                                : item.status === 'in_progress' ? (message.isStreaming ? <Loader2 size={14} className={`${controls.spin} ${styles.todoIcon} ${styles.todoIconInProgress}`} /> : <CircleDot size={14} className={`${styles.todoIcon} ${styles.todoIconInProgress}`} />)
                                    : item.status === 'cancelled' ? <CircleX size={14} className={`${styles.todoIcon} ${styles.todoIconCancelled}`} />
                                        : <Circle size={14} className={`${styles.todoIcon} ${styles.todoIconPending}`} />}
                            <span>{item.content}</span>
                        </li>
                    ))}
                </ul>
            </div>
        </PartScope>
    );
};

interface ToolTraceViewProps {
    traces: ToolTraceItem[];
    isMobile: boolean;
    onExecuteOperation: (operation: PendingOperation) => Promise<void>;
    onRejectOperation: (operation: PendingOperation) => void;
    /** A question's card answered (`ask_user`). */
    onAnswerQuestion: (operation: PendingOperation, answers: QuestionAnswer[]) => void;
    /** "Always allow": the operation kind runs without a click for the rest of the page session. */
    onAllowKindAlways: (kind: string) => void;
    /** A file a call made opened: in the app's viewer, or a score in the chat's (paging through `siblings`). */
    onOpenAttachment?: (attachment: ChatAttachment, siblings: ChatAttachment[], playback?: ChatPlayback) => void;
    /** A stored message's cut items, put back whole (absent while a turn streams). */
    onLoadWhole?: () => Promise<void>;
    /** The turn is still streaming: the run of lines at the end stays open. */
    live?: boolean;
}

/**
 * The jobs a call started (`chat_job`), a row each: the kind's icon, what it makes, where it stands, a bar while
 * it runs and, once it is done, the pictures, sounds and scores it made (chat-media-output-and-noise-2026-10-28.md).
 */
const TraceJobs: React.FC<{
    jobs: NonNullable<ToolTraceItem['jobs']>;
    /** What a job with no name of its own is called: its tool. */
    fallbackName: string;
    onOpenAttachment: ToolTraceViewProps['onOpenAttachment'];
}> = ({ jobs, fallbackName, onOpenAttachment }) => {
    const { t } = useTranslation();
    const { fileUrl } = useChatTransport();
    const rowFor = useContext(JobRowContext);
    return (
        <div className={styles.jobList}>
            {jobs.map((job, index) => {
                const jobId = String(job.job_id || '');
                const row = rowFor(jobId);
                const known = row.kind === 'known' ? row : undefined;
                const kind = known?.jobKind ?? job.kind;
                const Icon = (kind && JOB_ICONS[kind]) || Wrench;
                const made = known?.outputs[0]?.name || job.output_name;
                const from = job.source ? baseName(job.source) : known?.sourceName;
                const active = known?.state === 'pending' || known?.state === 'running';
                const status = !known
                    ? t(row.kind === 'gone' ? 'chat.progress.jobGone' : 'chat.progress.jobChecking')
                    : known.state === 'pending'
                        ? t('chat.progress.queued')
                        : known.state === 'running'
                            ? `${Math.round(known.progress)}%`
                            : known.state === 'completed'
                                ? t('chat.progress.completed')
                                : known.state === 'failed'
                                    ? t('chat.progress.failed')
                                    : t('chat.progress.cancelled');
                const shown = known?.state === 'completed' ? jobOutputAttachments(known.outputs, fileUrl) : [];
                return (
                    <div key={jobId || index} className={styles.job}>
                        <div className={styles.jobLine}>
                            <Icon size={13} className={styles.jobIcon} />
                            <span className={`${controls.ellipsis} ${styles.jobName}`}>{made || from || fallbackName}</span>
                            {made && from && <span className={`${controls.ellipsis} ${styles.jobFrom}`}>{from}</span>}
                            <span className={known?.state === 'failed' ? styles.jobStatusFailed : styles.jobStatus}>{status}</span>
                        </div>
                        {active && (
                            <div className={controls.progressTrack}>
                                <div className={`${styles.jobBar} ${styles.progressRunning}`} style={{ width: `${known.progress}%` }} />
                            </div>
                        )}
                        {known?.state === 'failed' && known.error && (
                            <div className={styles.jobError}>{known.error}</div>
                        )}
                        {shown.length > 0 && <MessageAttachments items={shown} flush onOpenAttachment={onOpenAttachment} />}
                    </div>
                );
            })}
        </div>
    );
};

const ToolTraceBody: React.FC<ToolTraceViewProps> = ({
    traces,
    isMobile,
    onExecuteOperation,
    onRejectOperation,
    onAnswerQuestion,
    onAllowKindAlways,
    onOpenAttachment,
    onLoadWhole,
    live = false,
}) => {
    const { t, i18n } = useTranslation();
    // Thinking, calls, folded runs, diffs and arguments (collapsed until
    // asked for) and sub-agents.
    const panels = useOpenPanels();
    const urls = useAttachmentUrls();
    const readOnly = useChatReadOnly();
    const pictures = useChatPictures();
    const { tools, jobs: followsJobs } = useChatHost();
    // On the design page a page goes to the canvas, not into a card that runs it here.
    const openOnCanvas = useContext(OpenOnCanvasContext);
    const [failedSearchSrcs, setFailedSearchSrcs] = useState<Set<string>>(() => new Set());
    const [loadedSearchSrcs, setLoadedSearchSrcs] = useState<Set<string>>(() => new Set());
    const markSearchImage = useCallback((src: string, loaded: boolean) => {
        (loaded ? setLoadedSearchSrcs : setFailedSearchSrcs)((prev) => {
            if (prev.has(src)) return prev;
            const next = new Set(prev);
            next.add(src);
            return next;
        });
    }, []);
    if (!traces || traces.length === 0) return null;

    const toolName = (trace: ToolTraceItem) => {
        return toolLabel(trace.tool, tools, i18n.language, t) ?? (trace.label || trace.tool);
    };
    const duration = (ms: number) => {
        if (ms < SHOWN_DURATION_MIN_MS) return '';
        const { key, value } = durationText(ms);
        return t(key, { value });
    };

    const renderTraceThinking = (trace: ToolTraceItem, traceIndex: number, live: boolean) => {
        const key = `${traceIndex}:thinking`;
        return (
            <StreamedThinking
                key={`thinking-${trace.step ?? 'x'}-${traceIndex}`}
                text={trace.content || ''}
                live={live}
                expanded={panels.isOpen(key)}
                onToggle={() => panels.toggle(key)}
            />
        );
    };

    const renderAssistantText = (trace: ToolTraceItem, traceIndex: number) => {
        const content = trace.content || '';
        if (!content.trim()) return null;
        return (
            <div
                key={`assistant-text-${trace.step ?? 'x'}-${traceIndex}`}
                className={`${styles.assistantText} ${trace.discarded ? styles.assistantTextDiscarded : ''}`}
            >
                {trace.discarded && (
                    <div className={styles.discardedNote}>
                        {t(`chat.discardedReply.${trace.discarded}`, { defaultValue: t('chat.discardedReply.default') })}
                    </div>
                )}
                <ChatMarkdown content={content} normalizeMathDelimiters zoomableMedia allowImageSrc={pictures.mayLoad} streaming={live} />
            </div>
        );
    };

    // A message the user sent while the turn answered, where the model read
    // it: the user's words, as the user's bubble draws them, at the far end
    // (chat-steer-and-stop-restore-2026-11-23.md).
    const renderSteer = (trace: ToolTraceItem, traceIndex: number) => {
        const content = trace.content || '';
        if (!content.trim()) return null;
        return (
            <div key={`steer-${trace.step ?? 'x'}-${traceIndex}`} className={styles.steer}>
                <div className={styles.steerLabel}>
                    <CornerDownRight size={12} aria-hidden="true" />
                    {t('chat.steer.label')}
                </div>
                <div className={styles.steerBubble}>{content}</div>
            </div>
        );
    };

    // While a call that starts a job runs (a generation kept in the chat
    // waits for its job): a moving bar and what it is doing.
    const parseInlineProgress = (progress?: string): { percent?: number; label?: string } => {
        const trimmed = progress?.trim();
        if (!trimmed) return {};
        const match = /^(\d{1,3})%(?:\s+(.*))?$/.exec(trimmed);
        if (match) {
            return {
                percent: Math.min(100, Math.max(0, Number(match[1]))),
                label: match[2]?.trim() || undefined,
            };
        }
        return { label: trimmed };
    };

    // An AI-Router job while its call is still running (or a generation tool
    // waits for its job): a moving or determinate bar and what it is doing.
    const renderInlineProgress = (trace: ToolTraceItem) => {
        const job = toolInfo(trace.tool, tools)?.job;
        if (!job || trace.type !== 'tool_start') return null;
        const { percent, label } = parseInlineProgress(trace.progress);
        // A job that waits is told by its state, in these words: its turn (with how many are ahead) or its model loading.
        const waiting = trace.progress_state === 'queued'
            ? (trace.progress_ahead === undefined ? t('chat.progress.waitQueued') : t('chat.progress.waitQueuedAhead', { ahead: trace.progress_ahead }))
            : trace.progress_state === 'loading' ? t('chat.progress.waitLoading') : undefined;
        const parts = [t(RUNNING_LABELS[job])];
        if (waiting) parts.push(waiting);
        if (percent !== undefined) parts.push(`${percent}%`);
        if (label) parts.push(label);
        return (
            <div className={styles.inlineProgress}>
                <div
                    className={controls.progressTrack}
                    role={percent !== undefined ? 'progressbar' : undefined}
                    aria-valuenow={percent}
                    aria-valuemin={percent !== undefined ? 0 : undefined}
                    aria-valuemax={percent !== undefined ? 100 : undefined}
                >
                    <div
                        className={`${styles.inlineProgressBar} ${styles.progressRunning}${percent === undefined ? ` ${controls.progressIndeterminate}` : ''}`}
                        style={percent !== undefined ? { width: `${percent}%` } : undefined}
                    />
                </div>
                <div className={styles.inlineProgressLabel}>{parts.join(' · ')}</div>
            </div>
        );
    };

    // Only in an app that follows jobs (`ChatHost.jobs`): elsewhere nothing would ever say how one stands.
    const renderJobs = (trace: ToolTraceItem) => (
        followsJobs && trace.jobs && trace.jobs.length > 0
            ? <TraceJobs jobs={trace.jobs} fallbackName={toolName(trace)} onOpenAttachment={onOpenAttachment} />
            : null
    );

    // The card of an operation that waits for the user's click, or runs
    // after it (ApprovalCard.tsx). Settled, it is its call's line: what it
    // did opens from the line (renderOperationOutcome), a refusal or a
    // failure is said under it.
    const renderOperationCard = (trace: ToolTraceItem, traceIndex: number, nested = false) => {
        const status = operationStatus(trace);
        if (!awaitsUser(status)) return null;
        const operation = trace.pending_operation;
        // A question has its own card; a child never asks.
        if (isQuestionCard(operation)) {
            return operation && !nested && !readOnly ? <QuestionCard operation={operation} onAnswer={onAnswerQuestion} /> : null;
        }
        return (
            <ApprovalCardView
                trace={trace}
                panelKey={`${traceIndex}:${trace.agent_id || 'main'}`}
                panels={panels}
                busy={status === 'executing'}
                nested={nested}
                onExecute={onExecuteOperation}
                onReject={onRejectOperation}
                onAllowKindAlways={onAllowKindAlways}
            />
        );
    };

    // What a settled operation did (or would have done, when it failed), in
    // its line's body: the summary, the change and where it went.
    const renderOperationOutcome = (trace: ToolTraceItem, traceIndex: number) => {
        const status = operationStatus(trace);
        if (status !== 'executed' && status !== 'error') return null;
        const preview = (trace.operation_result?.preview || trace.pending_operation?.preview || {}) as Record<string, unknown>;
        const summary = (typeof preview.summary === 'string' && preview.summary) || trace.operation_summary;
        const path = trace.operation_result?.target?.path || trace.pending_operation?.target?.path;
        const diff = typeof preview.diff === 'string' && preview.diff.trim() ? preview.diff : '';
        if (!summary && !path && !diff) return null;
        return (
            <>
                {summary && <div>{summary}</div>}
                {diff && (
                    <DiffPreview
                        diff={diff}
                        panelKey={`${traceIndex}:${trace.agent_id || 'main'}:diff`}
                        panels={panels}
                        added={typeof preview.added_lines === 'number' ? preview.added_lines : undefined}
                        removed={typeof preview.removed_lines === 'number' ? preview.removed_lines : undefined}
                    />
                )}
                {path && (
                    <CardTarget label={t(status === 'executed' ? 'chat.operations.resultPath' : 'chat.operations.target')}>{path}</CardTarget>
                )}
            </>
        );
    };

    // What `run_code` did (chat-code-execution-2026-09-24.md): the Python it
    // ran and what that printed, behind the line's toggle -- the answer is
    // usually the chart, and the code is there for whoever wants to check
    // the arithmetic.
    const renderCodeRun = (trace: ToolTraceItem) => {
        if (toolInfo(trace.tool, tools)?.class !== 'code') return null;
        const output = trace.type === 'tool_start' ? undefined : trace.content;
        if (!trace.code && !output) return null;
        return (
            <>
                {trace.code && (
                    <>
                        <div className={styles.bodyLabel}>{t('chat.runCode.source')}</div>
                        <CodeBlock kind="source">{trace.code}</CodeBlock>
                    </>
                )}
                {output && (
                    <>
                        <div className={styles.bodyLabel}>{t('chat.toolTrace.output')}</div>
                        <CodeBlock kind="output">{output}</CodeBlock>
                    </>
                )}
            </>
        );
    };

    // The pictures `run_code` left, under its line. A tap opens one full
    // screen; a modified click still opens it in a new tab, as the link
    // always did.
    const renderCodeFigures = (trace: ToolTraceItem) => {
        if (toolInfo(trace.tool, tools)?.class !== 'code' || !trace.figures || trace.figures.length === 0) return null;
        return (
            <div className={styles.codeFigures}>
                {trace.figures.map((figure) => (
                    <ZoomableImage
                        key={figure.id}
                        className={styles.codeFigure}
                        imageClassName={styles.codeFigureImage}
                        href={urls.attachmentUrl(figure.id)}
                        src={(urls.attachmentPreviewUrl ?? urls.attachmentUrl)(figure.id)}
                        alt={figure.name}
                        loading="lazy"
                    >
                        <div className={styles.codeFigureCaption}>{figure.name}</div>
                    </ZoomableImage>
                ))}
            </div>
        );
    };

    // Where a conversion, a download or an upscale reads and writes, behind the line's toggle.
    const renderJobDetails = (trace: ToolTraceItem) => {
        const upscale = toolInfo(trace.tool, tools)?.job === 'upscale' && (trace.job_id || trace.model_id || trace.scale || trace.output_filename);
        if (!(upscale || trace.source_label || trace.target_format || typeof trace.save_to_app === 'boolean')) return null;
        return (
            <div className={styles.jobDetails}>
                {upscale && (
                    <>
                        {trace.job_id && (
                            <div>{t('chat.toolTrace.jobId')}: {trace.job_id}</div>
                        )}
                        {trace.model_id && (
                            <div>{t('chat.toolTrace.model')}: {trace.model_id}</div>
                        )}
                        {typeof trace.scale === 'number' && (
                            <div>{t('chat.toolTrace.scale')}: {trace.scale}x</div>
                        )}
                        {trace.output_filename && (
                            <div>{t('chat.toolTrace.outputFilename')}: {trace.output_filename}</div>
                        )}
                    </>
                )}
                {trace.source_label && (
                    <div>{t('chat.toolTrace.sourceFile')}: {trace.source_label}</div>
                )}
                {trace.target_format && (
                    <div>{t('chat.toolTrace.targetFormat')}: {trace.target_format.toUpperCase()}</div>
                )}
                {typeof trace.save_to_app === 'boolean' && (
                    <div>{t('chat.toolTrace.saveTo')}: {trace.save_to_app ? t('chat.toolTrace.savedInApp') : t('chat.toolTrace.temporaryDownload')}</div>
                )}
            </div>
        );
    };

    // `generate_image` / `generate_music` with `output=chat`: the files kept in
    // the conversation, shown here as the message's attachments are (the
    // model saves them into the app when asked).
    const renderGeneratedFiles = (trace: ToolTraceItem) => {
        const files = generatedFilesOf(trace);
        if (files.length === 0) return null;
        return <MessageAttachments items={files.map((file) => generatedAttachment(file, urls.attachmentUrl))} flush onOpenAttachment={onOpenAttachment} />;
    };

    // `video_frames`: the stills the model looked at, each labelled with
    // its moment; a tap opens one full screen.
    const renderVideoFrames = (trace: ToolTraceItem) => {
        // Frames a read tool took (a code run's pictures are in its own block).
        if (toolInfo(trace.tool, tools)?.class !== 'read' || !trace.figures || trace.figures.length === 0) return null;
        return (
            <div className={styles.frameGrid}>
                {trace.figures.map((figure) => (
                    <ZoomableImage
                        key={figure.id}
                        imageClassName={styles.frameImage}
                        className={`${styles.frame} ${chatHover.traceFrame}`}
                        href={urls.attachmentUrl(figure.id)}
                        src={(urls.attachmentPreviewUrl ?? urls.attachmentUrl)(figure.id)}
                        alt={figure.name}
                        loading="lazy"
                    >
                        <span className={styles.frameTime}>{figure.label || figure.name}</span>
                    </ZoomableImage>
                ))}
            </div>
        );
    };

    // A search's pictures: the thumbnails the server fetched and filed in
    // the conversation, each opening the page it is from. One it could not
    // fetch (or that failed to load) is not drawn (chat-ui-feedback-2026-10-29.md U7),
    // and none is drawn before its picture has loaded, so one that fails never
    // shows for a moment (chat-search-thumbnails-2026-11-25.md). The pictures
    // load eagerly: a lazy one that is not drawn would never load.
    const renderSearchImages = (trace: ToolTraceItem) => {
        const drawn = drawnSearchImages(trace, pictures).filter(({ src }) => !failedSearchSrcs.has(src));
        if (drawn.length === 0) return null;
        return (
            <div className={styles.searchImages} hidden={!drawn.some(({ src }) => loadedSearchSrcs.has(src))}>
                <div className={styles.searchImageGrid}>
                    {drawn.map(({ image, src }, imageIndex) => {
                        const targetUrl = image.page_url || image.image_url;
                        const title = image.title || image.page_url || image.image_url || t('chat.toolTrace.imageFallback');
                        return (
                            <a
                                key={`${src}-${imageIndex}`}
                                href={safeLink(targetUrl)}
                                target="_blank"
                                rel="noreferrer"
                                aria-label={title}
                                title={title}
                                className={styles.searchImageCard}
                                hidden={!loadedSearchSrcs.has(src)}
                            >
                                <div className={styles.searchImagePreview}>
                                    <img
                                        src={src}
                                        alt={title}
                                        className={styles.searchImageThumbnail}
                                        onLoad={() => markSearchImage(src, true)}
                                        onError={() => markSearchImage(src, false)}
                                    />
                                    {image.page_url && (
                                        <div className={styles.searchImageLinkBadge}>
                                            <ExternalLink size={isMobile ? 10 : 11} />
                                        </div>
                                    )}
                                </div>
                                {!isMobile && (
                                    <div className={styles.searchImageCaption}>
                                        <div className={styles.searchImageTitle}>
                                            {title}
                                        </div>
                                        {(image.engine || image.category) && (
                                            <div className={styles.searchImageMeta}>
                                                {[image.engine, image.category].filter(Boolean).join(' · ')}
                                            </div>
                                        )}
                                    </div>
                                )}
                            </a>
                        );
                    })}
                </div>
            </div>
        );
    };

    // One `task` sub-agent: header (status, model, steps), then its own
    // tool events and report folded underneath.
    const renderSubagent = (trace: ToolTraceItem, traceIndex: number) => {
        const info = trace.subagent;
        const key = `${traceIndex}:${trace.agent_id || 'agent'}:subagent`;
        const expanded = panels.isOpen(key);
        const status = info?.status || 'running';
        const statusLabel = status === 'running'
            ? t('chat.subagent.running')
            : status === 'error'
                ? t('chat.subagent.failed')
                : t('chat.subagent.done');
        const children = trace.children || [];
        return (
            <div key={`subagent-${trace.agent_id || traceIndex}`} className={styles.subagent} data-status={status}>
                <button
                    type="button"
                    className={`${styles.subagentToggle} ${chatHover.subagentToggle}`}
                    onClick={() => panels.toggle(key)}
                    aria-expanded={expanded}
                >
                    {status === 'running' ? <Loader2 size={14} className={`${controls.spin} ${styles.subagentIcon}`} /> : status === 'error' ? <CircleX size={14} className={`${styles.subagentFailed} ${styles.subagentIcon}`} /> : <Bot size={14} className={styles.subagentIcon} />}
                    <span className={`${controls.ellipsis} ${styles.subagentTitle}`}>{trace.label || info?.description || t('chat.subagent.title')}</span>
                    <span className={`${controls.ellipsis} ${styles.subagentMeta}`}>
                        {[
                            info?.model_label,
                            info?.agent,
                            typeof info?.steps === 'number'
                                ? t('chat.subagent.steps', { steps: info.steps, calls: info.tool_calls ?? children.length })
                                : (children.length > 0 ? t('chat.subagent.steps', { steps: '…', calls: children.length }) : ''),
                            typeof trace.duration_ms === 'number' ? duration(trace.duration_ms) : '',
                        ].filter(Boolean).join(' · ')}
                    </span>
                    <span className={`${styles.subagentStatus}${status === 'error' ? ` ${styles.subagentStatusFailed}` : ''}`}>{statusLabel}</span>
                    {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                </button>
                {expanded && (
                    <div className={styles.subagentBody}>
                        {children.length > 0 && (
                            <div className={styles.subagentChildren}>
                                {callEntries(children).map((entry) => renderEntry(entry, true, status === 'running' ? children.length - 1 : -1))}
                            </div>
                        )}
                        {info?.report && (
                            <div className={styles.subagentReport}>
                                <ChatMarkdown content={info.report} normalizeMathDelimiters zoomableMedia allowImageSrc={pictures.mayLoad} />
                            </div>
                        )}
                        {info?.error && (
                            <div className={styles.subagentError}>{info.error}</div>
                        )}
                    </div>
                )}
            </div>
        );
    };

    // One call, one line: its icon, name, arguments and time. What the model
    // read (the output, a job's paths, a code run) opens from the line; what
    // the user is meant to see is drawn under it, at the name's indent.
    const renderCall = (trace: ToolTraceItem, index: number, nested: boolean) => {
        const key = `${index}:${trace.agent_id || 'main'}:call`;
        const open = panels.isOpen(key);
        const output = trace.type === 'tool_start' ? undefined : trace.summary;
        const codeRun = renderCodeRun(trace);
        const jobDetails = renderJobDetails(trace);
        const savedFiles = trace.uploaded_count !== undefined && trace.type === 'tool_result';
        const abridged = Boolean(trace.abridged && onLoadWhole);
        const operation = operationStatus(trace);
        const outcome = renderOperationOutcome(trace, index);
        const error = trace.error || (operation === 'error' ? trace.operation_error : undefined);
        // A search's pictures are fetched only when the reader opens its line
        // (chat-search-images-on-open-2026-12-04.md).
        const searchImages = drawnSearchImages(trace, pictures).length > 0;
        const hasBody = Boolean(output || codeRun || jobDetails || savedFiles || abridged || outcome || searchImages);
        const opens = hasBody || Boolean(error);
        const head = (
            <>
                <CallIcon trace={trace} tools={tools} />
                <span className={`${controls.ellipsis} ${styles.lineName}`}>{toolName(trace)}</span>
                {trace.detail && <span className={`${controls.ellipsis} ${styles.lineDetail}`}>{trace.detail}</span>}
                <span className={styles.lineEnd}>
                    {typeof trace.duration_ms === 'number' && duration(trace.duration_ms)}
                    {opens && (open ? <ChevronUp size={13} /> : <ChevronDown size={13} />)}
                </span>
            </>
        );
        return (
            <div key={`call-${index}`} className={styles.call}>
                {opens ? (
                    <button type="button" className={`${controls.plainButton} ${styles.line}`} onClick={() => panels.toggle(key)} aria-expanded={open}>
                        {head}
                    </button>
                ) : (
                    <div className={styles.line}>{head}</div>
                )}
                {error && (
                    <div className={open ? styles.callErrorWhole : styles.callError}>{error}</div>
                )}
                {operation === 'rejected' && (
                    <div className={styles.callNote}><span>{t('chat.operations.rejected')}</span></div>
                )}
                {open && hasBody && (
                    <div className={styles.callBody}>
                        {outcome}
                        {searchImages && renderSearchImages(trace)}
                        {output && <pre className={styles.callOutput}>{output}</pre>}
                        {codeRun}
                        {jobDetails}
                        {savedFiles && (
                            <div>{t('chat.progress.savedFiles', { count: trace.uploaded_count })}</div>
                        )}
                        {abridged && onLoadWhole && <AbridgedNote chars={trace.abridged_chars} onLoad={onLoadWhole} />}
                    </div>
                )}
                <div className={styles.callShown}>
                    {trace.type === 'tool_start' && trace.progress && !toolInfo(trace.tool, tools)?.job && (
                        <div className={styles.toolProgressLine}>{trace.progress}</div>
                    )}
                    {renderCodeFigures(trace)}
                    {trace.simulation && (openOnCanvas
                        ? <SimulationOnCanvas simulation={trace.simulation} onOpen={openOnCanvas} />
                        : <SimulationCard simulation={trace.simulation} />)}
                    {(() => {
                        const browserScreen = browserScreenOfTrace(trace);
                        return browserScreen?.screenshot_id ? <BrowserScreenCard screen={browserScreen} /> : null;
                    })()}
                    {renderGeneratedFiles(trace)}
                    {renderVideoFrames(trace)}
                    {!nested && renderInlineProgress(trace)}
                    {renderJobs(trace)}
                    {renderOperationCard(trace, index, nested)}
                    {isQuestionCard(trace.pending_operation) && (operation === 'answered' || operation === 'skipped') && (
                        <QuestionOutcome operation={trace.pending_operation} status={operation} answers={trace.question_answers} />
                    )}
                </div>
            </div>
        );
    };

    // Plain lines in a row, folded into one: how many calls, which tools,
    // how many failed and how long they took.
    const renderRun = (entry: Extract<TimelineEntry, { kind: 'run' }>) => {
        const key = `${entry.index}:run`;
        const open = panels.isOpen(key);
        const summary = runSummary(entry.entries);
        return (
            <div key={`run-${entry.index}`} className={styles.call}>
                <button type="button" className={`${controls.plainButton} ${styles.line}`} onClick={() => panels.toggle(key)} aria-expanded={open}>
                    <Layers size={14} className={styles.lineIcon} />
                    <span className={`${controls.ellipsis} ${styles.lineName}`}>{t('chat.toolTrace.run', { count: summary.calls })}</span>
                    <span className={`${controls.ellipsis} ${styles.lineDetail}`}>{summary.tools.map(toolName).join(t('chat.toolTrace.listSeparator'))}</span>
                    <span className={styles.lineEnd}>
                        {summary.failed > 0 && (
                            <span className={styles.runFailed}>{t('chat.toolTrace.runFailed', { count: summary.failed })}</span>
                        )}
                        {summary.durationMs > 0 && duration(summary.durationMs)}
                        {open ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                    </span>
                </button>
                {open && (
                    <div className={styles.runBody}>
                        {entry.entries.map((inner) => renderEntry(inner, false))}
                    </div>
                )}
            </div>
        );
    };

    // `writing`: the index of the item the model is still writing, the last
    // of a list that streams (-1 when none is).
    const renderEntry = (entry: TimelineEntry, nested: boolean, writing = -1): React.ReactNode => {
        if (entry.kind === 'run') return renderRun(entry);
        if (entry.kind === 'call') return renderCall(entry.trace, entry.index, nested);
        const { trace, index } = entry;
        return (
            <React.Fragment key={`item-${index}`}>
                {trace.type === 'thinking' && renderTraceThinking(trace, index, index === writing)}
                {trace.type === 'assistant_text' && renderAssistantText(trace, index)}
                {trace.type === 'steer' && renderSteer(trace, index)}
                {trace.type === 'tool_draft' && <ToolDraftLine trace={trace} name={toolName(trace)} />}
                {trace.type === 'subagent' && renderSubagent(trace, index)}
                {trace.abridged && onLoadWhole && <AbridgedNote chars={trace.abridged_chars} onLoad={onLoadWhole} />}
            </React.Fragment>
        );
    };

    return (
        <div className={styles.traceList}>
            {foldRuns(callEntries(traces), live, tools, { jobs: Boolean(followsJobs) }).map((entry) => renderEntry(entry, false, live ? traces.length - 1 : -1))}
        </div>
    );
};

/**
 * A call the model is still writing, of any tool: which tool, the file it
 * writes when it names one, and how many lines so far once there are any
 * (Issue #32, chat-tool-drafts-all-2026-12-11.md).
 */
const ToolDraftLine: React.FC<{ trace: ToolTraceItem; name: string }> = ({ trace, name }) => {
    const { t } = useTranslation();
    const draft = trace.draft;
    if (!draft) return null;
    return (
        <div className={styles.line} role="status">
            <Loader2 size={14} className={`${controls.spin} ${styles.lineIcon}`} />
            <span className={`${controls.ellipsis} ${styles.lineName}`}>{name}</span>
            <span className={`${controls.ellipsis} ${styles.lineDetail}`}>
                {draft.target ? t('chat.toolDraft.writingTo', { path: draft.target }) : t('chat.toolDraft.preparing')}
            </span>
            {draft.lines > 0 && <span className={styles.lineEnd}>{t('chat.toolDraft.lines', { count: draft.lines })}</span>}
        </div>
    );
};

/**
 * Under a stored card the server cut on the way out: how much it left out,
 * and the button that fetches the message's whole trace
 * (chat-history-light-2026-10-23.md).
 */
const AbridgedNote: React.FC<{ chars?: number; onLoad: () => Promise<void> }> = ({ chars, onLoad }) => {
    const { t } = useTranslation();
    const [state, setState] = useState<'idle' | 'loading' | 'failed'>('idle');
    const load = () => {
        setState('loading');
        onLoad().then(() => setState('idle'), () => setState('failed'));
    };
    return (
        <div className={styles.abridgedNote}>
            <span>{t('chat.thinkingPanel.omitted', { count: chars ?? 0 })}</span>
            <button type="button" className={styles.abridgedLoad} onClick={load} disabled={state === 'loading'}>
                {state === 'loading' ? <Loader2 size={12} className={controls.spin} /> : null}
                {state === 'failed' ? t('chat.thinkingPanel.loadFailed') : t('chat.abridged.load')}
            </button>
        </div>
    );
};

/** The part as an app draws it: in the chat's scope, which it makes round itself when no `AIChat` is above (partScope.tsx). */
const ToolTraceView: React.FC<ToolTraceViewProps> = (props) => (
    <PartScope><ToolTraceBody {...props} /></PartScope>
);

export default ToolTraceView;
