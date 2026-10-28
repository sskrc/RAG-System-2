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
 * at the same position. The job lists and the approval actions come in as
 * props.
 */

import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Bot, Check, ChevronDown, ChevronUp, Circle, CircleCheck, CircleDot, CircleX, Code2, ExternalLink, FilePen, FileText, FolderInput, Globe, Image as ImageIcon, Layers, ListChecks, Loader2, Plug, ShieldCheck, Wrench, X, type LucideIcon } from 'lucide-react';
import { apiUrl, routes } from '../../lib/api';
import GrowiMarkdownPreview from '../Markdown/GrowiMarkdownPreview';
import { isChatImageSrc } from './chatImagePolicy';
import ZoomableImage from '../common/ZoomableImage';
import SimulationCard from './SimulationCard';
import MessageAttachments from './MessageAttachments';
import type { ChatAttachment, Message, RunCodeFigure, ToolTraceItem } from './chatTypes';
import { generatedFilesOf } from './chatMessages';
import type { JobRow } from './useJobRows';
import { alwaysAllowKey, collapsedArguments } from './operationFollowUp';
import { CHAT_TOOLS, type ToolClass, type ToolJob } from '../../types/chatTools.generated';
import { StreamedThinking } from './ThinkingPanel';
import { callEntries, durationText, foldRuns, runSummary, toolNameKey, type TimelineEntry } from './traceTimeline';
import styles from './ToolTraceView.module.css';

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
};

/** A call's icon: turning while it runs, a cross when it failed, else the kind of tool. */
const CallIcon: React.FC<{ trace: ToolTraceItem }> = ({ trace }) => {
    if (trace.type === 'tool_start') return <Loader2 size={14} className={`animate-spin ${styles.lineIcon}`} />;
    if (trace.type === 'tool_error') return <CircleX size={14} className={`${styles.lineIcon} ${styles.lineIconFailed}`} />;
    const toolClass = CHAT_TOOLS[trace.tool]?.class;
    const Icon = toolClass ? CLASS_ICONS[toolClass] : Plug;
    return <Icon size={14} className={styles.lineIcon} />;
};

/** A file a generation kept in the conversation, as a message's attachment. */
const generatedAttachment = (file: RunCodeFigure): ChatAttachment => ({
    id: file.id,
    kind: file.mime.startsWith('image/') ? 'image' : 'document',
    name: file.name,
    mime: file.mime,
    size: file.size,
    previewUrl: apiUrl(routes.aiChatAttachment, { attachment_id: file.id }),
});

/** Which of a message's panels are open, by key; the toggle opens a closed one and closes an open one. */
const useOpenPanels = () => {
    const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
    const toggle = (key: string) => setOpen((prev) => {
        const next = new Set(prev);
        if (!next.delete(key)) next.add(key);
        return next;
    });
    return { isOpen: (key: string) => open.has(key), toggle };
};

// The model's checklist (`todo_write`), above the tool trace.
export const TodoList: React.FC<{ message: Message }> = ({ message }) => {
    const { t } = useTranslation();
    const todos = message.todos || [];
    if (todos.length === 0) return null;
    const completed = todos.filter((item) => item.status === 'completed').length;
    return (
        <div className="chat-todo">
            <div className="chat-todo-title">
                <ListChecks size={13} />
                <span>{t('chat.todo.title')}</span>
                <span className={styles.todoCount}>{completed}/{todos.length}</span>
            </div>
            <ul className="chat-todo-list">
                {todos.map((item) => (
                    <li key={item.id} className={`chat-todo-item is-${item.status}`}>
                        {item.status === 'completed' ? <CircleCheck size={14} className={styles.todoIconCompleted} />
                            : item.status === 'in_progress' ? (message.isStreaming ? <Loader2 size={14} className={`animate-spin ${styles.todoIconInProgress}`} /> : <CircleDot size={14} className={styles.todoIconInProgress} />)
                                : item.status === 'cancelled' ? <CircleX size={14} className={styles.todoIconCancelled} />
                                    : <Circle size={14} className={styles.todoIconPending} />}
                        <span>{item.content}</span>
                    </li>
                ))}
            </ul>
        </div>
    );
};

interface ToolTraceViewProps {
    traces: ToolTraceItem[];
    isMobile: boolean;
    jobRows: { rowFor: (jobId: string) => JobRow };
    onExecuteOperation: (operation: PendingOperation) => Promise<void>;
    onRejectOperation: (operation: PendingOperation) => void;
    /** "Always allow": the operation kind runs without a click for the rest of the page session. */
    onAllowKindAlways: (kind: string) => void;
    onOpenVideoAt: (uuid: string, seconds: number) => void;
    /** A stored message's cut items, put back whole (absent while a turn streams). */
    onLoadWhole?: () => Promise<void>;
    /** The turn is still streaming: the run of lines at the end stays open. */
    live?: boolean;
}

const ToolTraceView: React.FC<ToolTraceViewProps> = ({
    traces,
    isMobile,
    jobRows,
    onExecuteOperation,
    onRejectOperation,
    onAllowKindAlways,
    onOpenVideoAt,
    onLoadWhole,
    live = false,
}) => {
    const { t } = useTranslation();
    // Thinking, calls, folded runs, diffs and arguments (collapsed until
    // asked for) and sub-agents.
    const panels = useOpenPanels();
    if (!traces || traces.length === 0) return null;

    const toolName = (trace: ToolTraceItem) => {
        const key = toolNameKey(trace.tool);
        return key ? t(key) : (trace.label || trace.tool);
    };
    const duration = (ms: number) => {
        const { key, value } = durationText(ms);
        return t(key, { value });
    };

    const renderTraceThinking = (trace: ToolTraceItem, traceIndex: number) => {
        const key = `${traceIndex}:thinking`;
        return (
            <StreamedThinking
                key={`thinking-${trace.step ?? 'x'}-${traceIndex}`}
                text={trace.content || ''}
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
                <GrowiMarkdownPreview content={content} normalizeMathDelimiters zoomableMedia allowImageSrc={isChatImageSrc} />
            </div>
        );
    };

    const renderInlineProgress = (trace: ToolTraceItem) => {
        // The job the tool's card starts, from the backend's table of tools.
        const job = CHAT_TOOLS[trace.tool]?.job;
        const imageUpscaleTool = job === 'upscale';
        if (!job) return null;
        // 未承認の pending 操作は承認カード側で状態を表すため、進捗バーは出さない
        if (trace.pending_operation) return null;
        // Files the call put in the conversation are its result: no bar under them.
        if (generatedFilesOf(trace).length > 0) return null;
        const trackedRow = imageUpscaleTool && trace.job_id ? jobRows.rowFor(trace.job_id) : undefined;
        const trackedImageUpscaleJob = trackedRow?.kind === 'known' ? trackedRow : undefined;
        const trackedImageUpscaleStatus = trackedImageUpscaleJob?.state;
        const trackedImageUpscaleDetail = trackedImageUpscaleJob?.stage || undefined;
        const isImageUpscaleRunning = imageUpscaleTool
            && (
                trace.type === 'tool_start'
                || trackedImageUpscaleStatus === 'pending'
                || trackedImageUpscaleStatus === 'running'
            );
        const isRunning = trace.type === 'tool_start'
            || (imageUpscaleTool && isImageUpscaleRunning);
        // An upscale whose job failed after its call came back.
        const jobFailed = imageUpscaleTool && trace.type === 'tool_result' && trackedImageUpscaleStatus === 'failed';
        // A finished call says so with its icon, and a failed one under its
        // line: the bar is for what is still running. (A tool_result whose
        // job is no longer tracked, cleared from the panel or expired, is
        // finished too.)
        if (!isRunning && !jobFailed) return null;
        const percent = Math.max(0, Math.min(100, trackedImageUpscaleJob?.progress ?? 35));
        const progressLabel = jobFailed
            ? t('chat.progress.failed')
            : imageUpscaleTool
                ? t(trace.type === 'tool_start' ? 'chat.progress.imageUpscaleStarting' : 'chat.progress.imageUpscaleRunning')
                : t(RUNNING_LABELS[job]);
        return (
            <div className={styles.inlineProgress}>
                <div className="ai-tool-progress-track">
                    <div
                        className={`${trace.type === 'tool_start' && !imageUpscaleTool ? 'ai-tool-progress-bar is-indeterminate' : ''} ${styles.inlineProgressBar} ${jobFailed ? styles.progressFailed : styles.progressRunning}`}
                        style={{ width: imageUpscaleTool ? `${percent}%` : '45%' }}
                    />
                </div>
                <div className={styles.inlineProgressLabel}>
                    {imageUpscaleTool && trackedImageUpscaleDetail
                        ? trackedImageUpscaleDetail
                        : progressLabel}
                </div>
            </div>
        );
    };

    const renderFfmpegJobs = (trace: ToolTraceItem) => {
        // An upscale's one job is its inline progress.
        if (!trace.jobs || trace.jobs.length === 0 || CHAT_TOOLS[trace.tool]?.job === 'upscale') return null;
        return (
            <div className={styles.ffmpegJobList}>
                {trace.jobs.map((job) => {
                    const jobId = String(job.job_id || job.id || '');
                    const row = jobRows.rowFor(jobId);
                    const status = row.kind === 'known' ? row.state : '';
                    const progress = row.kind === 'known' ? row.progress : 0;
                    const failed = status === 'failed' || status === 'cancelled';
                    const complete = status === 'completed';
                    return (
                        <div
                            key={jobId || `${job.source_path || job.source_label}-${job.target_format}`}
                            className={styles.ffmpegJob}
                        >
                            <div
                                className={styles.ffmpegJobHeader}
                            >
                                <span className={`ui-text-ellipsis ${styles.ffmpegJobSource}`}>
                                    {job.source_path || job.source_label || t('chat.progress.ffmpegJob')}
                                </span>
                                <span className={styles.ffmpegJobStatus}>
                                    {row.kind === 'known'
                                        ? `${status} · ${Math.round(progress)}%`
                                        : row.kind === 'gone'
                                            ? t('chat.progress.jobGone')
                                            : t('chat.progress.jobChecking')}
                                </span>
                            </div>
                            <div className="ai-tool-progress-track">
                                <div
                                    className={`${styles.ffmpegJobBar} ${failed ? styles.progressFailed : complete ? styles.progressDone : row.kind === 'gone' ? styles.progressGone : styles.progressRunning}`}
                                    style={{ width: `${complete || row.kind === 'gone' ? 100 : progress}%` }}
                                />
                            </div>
                        </div>
                    );
                })}
            </div>
        );
    };

    // The change a pending edit would make, as the server's unified diff
    // (chat-agent-upgrade-2026-09-20.md). Collapsed past a few lines.
    const renderDiff = (diff: string, key: string, added?: number, removed?: number) => {
        const lines = diff.split('\n');
        const expanded = panels.isOpen(key);
        const limit = 8;
        const shown = expanded ? lines : lines.slice(0, limit);
        const lineClass = (line: string) => (
            line.startsWith('+') ? 'chat-diff-line--add'
                : line.startsWith('-') ? 'chat-diff-line--del'
                    : (line.startsWith('@@') || line.startsWith('...')) ? 'chat-diff-line--hunk'
                        : ''
        );
        return (
            <div className={styles.diffBlock}>
                <div className={styles.diffHeader}>
                    <span>{t('chat.operations.diff')}</span>
                    {(typeof added === 'number' || typeof removed === 'number') && (
                        <span>{t('chat.operations.lineCounts', { added: added ?? 0, removed: removed ?? 0 })}</span>
                    )}
                    {lines.length > limit && (
                        <button
                            type="button"
                            className="ui-quiet-action"
                            onClick={() => panels.toggle(key)}
                            aria-expanded={expanded}
                        >
                            {expanded ? t('chat.operations.hideDiff') : t('chat.operations.showDiff', { count: lines.length })}
                        </button>
                    )}
                </div>
                <pre className="chat-diff">
                    {shown.map((line, index) => (
                        <span key={index} className={lineClass(line)}>{line}{'\n'}</span>
                    ))}
                    {!expanded && lines.length > limit && (
                        <span className="chat-diff-line--hunk">{`... (+${lines.length - limit})`}</span>
                    )}
                </pre>
            </div>
        );
    };

    // What a call would send (an MCP tool's arguments, as the server wrote
    // them for the card), so the click is made knowing it
    // (security-review-2026-10-06.md SR-26). Collapsed past a few lines or
    // characters; the whole text is a click away, in a box that wraps.
    const renderArguments = (text: string, key: string) => {
        const lines = text.split('\n');
        const expanded = panels.isOpen(key);
        const collapsed = collapsedArguments(text);
        return (
            <div className={styles.argumentsBlock}>
                <div className={styles.argumentsHeader}>
                    <span>{t('chat.operations.arguments')}</span>
                    {collapsed !== null && (
                        <button
                            type="button"
                            className="ui-quiet-action"
                            onClick={() => panels.toggle(key)}
                            aria-expanded={expanded}
                        >
                            {expanded ? t('chat.operations.hideArguments') : t('chat.operations.showArguments', { count: lines.length })}
                        </button>
                    )}
                </div>
                <pre className="chat-code-output">{expanded || collapsed === null ? text : collapsed}</pre>
            </div>
        );
    };

    const renderPendingOperation = (trace: ToolTraceItem, traceIndex: number, nested = false) => {
        const operation = trace.pending_operation;
        const result = trace.operation_result;
        const status = trace.operation_status || (result ? 'executed' : operation ? 'pending' : undefined);
        if (!operation && !result && !trace.operation_error) return null;

        const preview = (operation?.preview || result?.preview || {}) as Record<string, unknown>;
        const previewSummary = typeof preview.summary === 'string' ? preview.summary : '';
        const warning = typeof preview.warning === 'string' && preview.warning
            ? preview.warning
            : (operation?.kind === 'delete_file' ? t('chat.operations.deleteWarning') : '');
        const busy = status === 'executing';
        const executed = status === 'executed';
        const rejected = status === 'rejected';
        const failed = status === 'error';
        const autoLabel = trace.auto_approved === 'full_access'
            ? t('chat.operations.autoFull')
            : trace.auto_approved === 'always'
                ? t('chat.operations.autoAlways')
                : '';
        const diffKey = `${traceIndex}:${trace.agent_id || 'main'}:diff`;
        const argumentsKey = `${traceIndex}:${trace.agent_id || 'main'}:arguments`;

        // Yellow while it waits for the click; what is settled is told in the
        // card's words, not its colour (a failure keeps a red edge).
        const tone = executed || rejected ? '' : failed ? styles.operationFailed : styles.operationWaiting;
        return (
            <div
                className={`${styles.operationCard} ${tone}`}
            >
                <div className={styles.operationHeader}>
                    {busy ? <Loader2 size={13} className="animate-spin" />
                        : executed ? <Check size={13} />
                            : rejected ? <X size={13} />
                                : failed ? <CircleX size={13} />
                                    : <AlertTriangle size={13} />}
                    <span>
                        {executed
                            ? t('chat.operations.executed')
                            : rejected
                                ? t('chat.operations.rejected')
                                : busy
                                    ? t('chat.operations.executing')
                                    : failed
                                        ? t('chat.operations.failed')
                                        : t('chat.operations.pending')}
                    </span>
                    {autoLabel && (
                        <span className={styles.operationAutoLabel}>· {autoLabel}</span>
                    )}
                </div>
                {(previewSummary || trace.operation_summary) && (
                    <div className={styles.operationSummary}>
                        {previewSummary || trace.operation_summary}
                    </div>
                )}
                {typeof preview.diff === 'string' && preview.diff.trim() && renderDiff(
                    preview.diff,
                    diffKey,
                    typeof preview.added_lines === 'number' ? preview.added_lines : undefined,
                    typeof preview.removed_lines === 'number' ? preview.removed_lines : undefined,
                )}
                {typeof preview.arguments === 'string' && preview.arguments.trim() && renderArguments(preview.arguments, argumentsKey)}
                {warning && status !== 'executed' && (
                    <div className={styles.operationWarning}>{warning}</div>
                )}
                {operation?.target?.path && (
                    <div className={styles.operationTarget}>
                        {t('chat.operations.target')}: {operation.target.path}
                    </div>
                )}
                {trace.operation_error && (
                    <div className={styles.operationError}>{trace.operation_error}</div>
                )}
                {result?.target?.path && (
                    <div className={styles.operationResultPath}>
                        {t('chat.operations.resultPath')}: {result.target.path}
                    </div>
                )}
                {operation && status === 'pending' && nested && (
                    <div className={styles.nestedPendingNote}>{t('chat.operations.nestedPending')}</div>
                )}
                {operation && status === 'pending' && !nested && (
                    <div className={styles.operationActions}>
                        <button
                            type="button"
                            onClick={() => void onExecuteOperation(operation)}
                            className={styles.executeButton}
                        >
                            <Check size={13} />
                            {t('chat.operations.execute')}
                        </button>
                        {alwaysAllowKey(operation) && (
                            <button
                                type="button"
                                onClick={() => {
                                    onAllowKindAlways(alwaysAllowKey(operation));
                                    void onExecuteOperation(operation);
                                }}
                                title={operation.kind === 'mcp_call'
                                    ? t('chat.operations.alwaysAllowToolHint', { tool: operation.target?.path || '' })
                                    : t('chat.operations.alwaysAllowHint')}
                                className={styles.alwaysAllowButton}
                            >
                                <ShieldCheck size={13} />
                                {t('chat.operations.alwaysAllow')}
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={() => onRejectOperation(operation)}
                            className={styles.rejectButton}
                        >
                            <X size={13} />
                            {t('chat.operations.reject')}
                        </button>
                    </div>
                )}
            </div>
        );
    };

    // What `run_code` did (chat-code-execution-2026-09-24.md): the Python it
    // ran and what that printed, behind the line's toggle -- the answer is
    // usually the chart, and the code is there for whoever wants to check
    // the arithmetic.
    const renderCodeRun = (trace: ToolTraceItem) => {
        if (CHAT_TOOLS[trace.tool]?.class !== 'code') return null;
        const output = trace.type === 'tool_start' ? undefined : trace.content;
        if (!trace.code && !output) return null;
        return (
            <>
                {trace.code && (
                    <>
                        <div className={styles.bodyLabel}>{t('chat.runCode.source')}</div>
                        <pre className="chat-code-source">{trace.code}</pre>
                    </>
                )}
                {output && (
                    <>
                        <div className={styles.bodyLabel}>{t('chat.toolTrace.output')}</div>
                        <pre className="chat-code-output">{output}</pre>
                    </>
                )}
            </>
        );
    };

    // The pictures `run_code` left, under its line. A tap opens one full
    // screen; a modified click still opens it in a new tab, as the link
    // always did.
    const renderCodeFigures = (trace: ToolTraceItem) => {
        if (CHAT_TOOLS[trace.tool]?.class !== 'code' || !trace.figures || trace.figures.length === 0) return null;
        return (
            <div className="chat-code-figures">
                {trace.figures.map((figure) => (
                    <ZoomableImage
                        key={figure.id}
                        className="chat-code-figure"
                        href={apiUrl(routes.aiChatAttachment, { attachment_id: figure.id })}
                        src={apiUrl(routes.aiChatAttachment, { attachment_id: figure.id })}
                        alt={figure.name}
                        loading="lazy"
                    >
                        <div className="chat-code-figure-caption">{figure.name}</div>
                    </ZoomableImage>
                ))}
            </div>
        );
    };

    // Where a conversion, a download or an upscale reads and writes, behind the line's toggle.
    const renderJobDetails = (trace: ToolTraceItem) => {
        const upscale = CHAT_TOOLS[trace.tool]?.job === 'upscale' && (trace.job_id || trace.model_id || trace.scale || trace.output_filename);
        if (!(upscale || trace.source_path || trace.source_label || trace.target_format || typeof trace.save_to_storage === 'boolean')) return null;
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
                {(trace.source_path || trace.source_label) && (
                    <div>{t('chat.toolTrace.sourceFile')}: {trace.source_path || trace.source_label}</div>
                )}
                {trace.target_format && (
                    <div>{t('chat.toolTrace.targetFormat')}: {trace.target_format.toUpperCase()}</div>
                )}
                {typeof trace.save_to_storage === 'boolean' && (
                    <div>{t('chat.toolTrace.saveTo')}: {trace.save_to_storage ? t('chat.toolTrace.storage') : t('chat.toolTrace.temporaryDownload')}</div>
                )}
            </div>
        );
    };

    // `generate_image` / `generate_music` with `output=chat`: the files kept in
    // the conversation, shown here as the message's attachments are (the
    // model files them in a folder when asked, `save_chat_files`).
    const renderGeneratedFiles = (trace: ToolTraceItem) => {
        const files = generatedFilesOf(trace);
        if (files.length === 0) return null;
        return <MessageAttachments items={files.map(generatedAttachment)} />;
    };

    // `video_frames`: the stills the model looked at, each labelled with
    // its moment. A still from a stored video opens the video there.
    const renderVideoFrames = (trace: ToolTraceItem) => {
        // Frames a read tool took (a code run's pictures are in its own block).
        if (CHAT_TOOLS[trace.tool]?.class !== 'read' || !trace.figures || trace.figures.length === 0) return null;
        return (
            <div className="chat-frame-grid">
                {trace.figures.map((figure) => {
                    const content = (
                        <>
                            <img src={apiUrl(routes.aiChatAttachment, { attachment_id: figure.id })} alt={figure.name} loading="lazy" />
                            <span className="chat-frame-time">{figure.label || figure.name}</span>
                        </>
                    );
                    const sourceUuid = figure.source_uuid;
                    return sourceUuid ? (
                        <button
                            key={figure.id}
                            type="button"
                            className="chat-frame"
                            onClick={() => onOpenVideoAt(sourceUuid, figure.seconds ?? 0)}
                            title={t('chat.frames.openAt', { time: figure.label || '' })}
                        >
                            {content}
                        </button>
                    ) : (
                        <ZoomableImage
                            key={figure.id}
                            className="chat-frame"
                            href={apiUrl(routes.aiChatAttachment, { attachment_id: figure.id })}
                            src={apiUrl(routes.aiChatAttachment, { attachment_id: figure.id })}
                            alt={figure.name}
                            loading="lazy"
                        >
                            <span className="chat-frame-time">{figure.label || figure.name}</span>
                        </ZoomableImage>
                    );
                })}
            </div>
        );
    };

    const renderSearchImages = (trace: ToolTraceItem) => {
        if (!trace.images || trace.images.length === 0) return null;
        return (
            <div className={`chat-image-results ${styles.searchImages}`}>
                <div className={`chat-image-grid ${styles.searchImageGrid}`}>
                    {trace.images.map((image, imageIndex) => {
                        // Only a picture the chat may load by itself: a search's
                        // or an MCP server's are elsewhere, and stay links
                        // (security-review-2026-10-07.md SC-52).
                        const fallbackSource = image.image_url && isChatImageSrc(image.image_url) ? image.image_url : undefined;
                        const previewSource = (image.thumbnail_url && isChatImageSrc(image.thumbnail_url) ? image.thumbnail_url : undefined)
                            || fallbackSource;
                        const targetUrl = image.page_url || image.image_url;
                        const title = image.title || image.page_url || image.image_url || t('chat.toolTrace.imageFallback');
                        return (
                            <a
                                key={`${targetUrl || previewSource || 'image'}-${imageIndex}`}
                                href={targetUrl}
                                target="_blank"
                                rel="noreferrer"
                                aria-label={title}
                                className={styles.searchImageCard}
                            >
                                <div className={`chat-image-frame ${styles.searchImagePreview}`}>
                                    {previewSource ? (
                                        <img
                                            src={previewSource}
                                            alt={title}
                                            loading="lazy"
                                            onError={(event) => {
                                                const imageElement = event.currentTarget;
                                                if (imageElement.dataset.fallbackApplied === 'true') return;
                                                if (fallbackSource && imageElement.src !== fallbackSource) {
                                                    imageElement.dataset.fallbackApplied = 'true';
                                                    imageElement.src = fallbackSource;
                                                }
                                            }}
                                            className={styles.searchImageThumbnail}
                                        />
                                    ) : (
                                        <div
                                            className="status-pane"
                                            >
                                                <ImageIcon size={20} />
                                            </div>
                                        )}
                                    {image.page_url && (
                                        <div
                                            className={styles.searchImageLinkBadge}
                                            >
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
            <div key={`subagent-${trace.agent_id || traceIndex}`} className={`chat-subagent is-${status}`}>
                <button
                    type="button"
                    className="chat-subagent-toggle"
                    onClick={() => panels.toggle(key)}
                    aria-expanded={expanded}
                >
                    {status === 'running' ? <Loader2 size={14} className="animate-spin" /> : status === 'error' ? <CircleX size={14} className="chat-subagent-failed" /> : <Bot size={14} />}
                    <span className="chat-subagent-title">{trace.label || info?.description || t('chat.subagent.title')}</span>
                    <span className="chat-subagent-meta">
                        {[
                            info?.model_label,
                            info?.agent,
                            typeof info?.steps === 'number'
                                ? t('chat.subagent.steps', { steps: info.steps, calls: info.tool_calls ?? children.length })
                                : (children.length > 0 ? t('chat.subagent.steps', { steps: '…', calls: children.length }) : ''),
                            typeof trace.duration_ms === 'number' ? duration(trace.duration_ms) : '',
                        ].filter(Boolean).join(' · ')}
                    </span>
                    <span className="chat-subagent-status">{statusLabel}</span>
                    {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                </button>
                {expanded && (
                    <div className="chat-subagent-body">
                        {children.length > 0 && (
                            <div className={styles.subagentChildren}>
                                {callEntries(children).map((entry) => renderEntry(entry, true))}
                            </div>
                        )}
                        {info?.report && (
                            <div className="chat-subagent-report">
                                <GrowiMarkdownPreview content={info.report} normalizeMathDelimiters zoomableMedia allowImageSrc={isChatImageSrc} />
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
        const hasBody = Boolean(output || codeRun || jobDetails || savedFiles || abridged);
        const opens = hasBody || Boolean(trace.error);
        const head = (
            <>
                <CallIcon trace={trace} />
                <span className={`ui-text-ellipsis ${styles.lineName}`}>{toolName(trace)}</span>
                {trace.detail && <span className={`ui-text-ellipsis ${styles.lineDetail}`}>{trace.detail}</span>}
                <span className={styles.lineEnd}>
                    {typeof trace.duration_ms === 'number' && duration(trace.duration_ms)}
                    {opens && (open ? <ChevronUp size={13} /> : <ChevronDown size={13} />)}
                </span>
            </>
        );
        return (
            <div key={`call-${index}`} className={styles.call}>
                {opens ? (
                    <button type="button" className={`ui-plain-button ${styles.line}`} onClick={() => panels.toggle(key)} aria-expanded={open}>
                        {head}
                    </button>
                ) : (
                    <div className={styles.line}>{head}</div>
                )}
                {trace.error && (
                    <div className={open ? styles.callErrorWhole : styles.callError}>{trace.error}</div>
                )}
                {open && hasBody && (
                    <div className={styles.callBody}>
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
                    {trace.type === 'tool_start' && trace.progress && (
                        <div className="chat-tool-progress-line">{trace.progress}</div>
                    )}
                    {renderCodeFigures(trace)}
                    {trace.simulation && <SimulationCard simulation={trace.simulation} />}
                    {renderGeneratedFiles(trace)}
                    {renderVideoFrames(trace)}
                    {renderSearchImages(trace)}
                    {!nested && renderInlineProgress(trace)}
                    {renderFfmpegJobs(trace)}
                    {renderPendingOperation(trace, index, nested)}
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
                <button type="button" className={`ui-plain-button ${styles.line}`} onClick={() => panels.toggle(key)} aria-expanded={open}>
                    <Layers size={14} className={styles.lineIcon} />
                    <span className={`ui-text-ellipsis ${styles.lineName}`}>{t('chat.toolTrace.run', { count: summary.calls })}</span>
                    <span className={`ui-text-ellipsis ${styles.lineDetail}`}>{summary.tools.map(toolName).join(t('chat.toolTrace.listSeparator'))}</span>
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

    const renderEntry = (entry: TimelineEntry, nested: boolean): React.ReactNode => {
        if (entry.kind === 'run') return renderRun(entry);
        if (entry.kind === 'call') return renderCall(entry.trace, entry.index, nested);
        const { trace, index } = entry;
        return (
            <React.Fragment key={`item-${index}`}>
                {trace.type === 'thinking' && renderTraceThinking(trace, index)}
                {trace.type === 'assistant_text' && renderAssistantText(trace, index)}
                {trace.type === 'tool_draft' && <ToolDraftLine trace={trace} name={toolName(trace)} />}
                {trace.type === 'subagent' && renderSubagent(trace, index)}
                {trace.abridged && onLoadWhole && <AbridgedNote chars={trace.abridged_chars} onLoad={onLoadWhole} />}
            </React.Fragment>
        );
    };

    return (
        <div className={styles.traceList}>
            {foldRuns(callEntries(traces), live).map((entry) => renderEntry(entry, false))}
        </div>
    );
};

/** A file the model is still writing: where, and how many lines so far. */
const ToolDraftLine: React.FC<{ trace: ToolTraceItem; name: string }> = ({ trace, name }) => {
    const { t } = useTranslation();
    const draft = trace.draft;
    if (!draft) return null;
    return (
        <div className={styles.line} role="status">
            <Loader2 size={14} className={`animate-spin ${styles.lineIcon}`} />
            <span className={`ui-text-ellipsis ${styles.lineName}`}>{name}</span>
            <span className={`ui-text-ellipsis ${styles.lineDetail}`}>
                {draft.target ? t('chat.toolDraft.writingTo', { path: draft.target }) : t('chat.toolDraft.preparing')}
            </span>
            <span className={styles.lineEnd}>{t('chat.toolDraft.lines', { count: draft.lines })}</span>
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
                {state === 'loading' ? <Loader2 size={12} className="animate-spin" /> : null}
                {state === 'failed' ? t('chat.thinkingPanel.loadFailed') : t('chat.abridged.load')}
            </button>
        </div>
    );
};

export default ToolTraceView;
