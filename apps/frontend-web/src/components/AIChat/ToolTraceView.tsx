/**
 * The timeline of one assistant message: the thinking line, the model's
 * checklist and the tool trace, with the card each tool event draws.
 *
 * Split out of `AIChat.tsx` (4,092 lines) as rendering only. Which panels
 * are open, the job lists and the approval actions stay in `ChatInterface`
 * and come in as props; nothing here keeps state of its own.
 */

import React from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Bot, Check, ChevronDown, ChevronUp, Circle, CircleCheck, CircleDot, CircleX, Code2, ExternalLink, Image as ImageIcon, ListChecks, Loader2, ShieldCheck, X } from 'lucide-react';
import { api } from '../../lib/api';
import GrowiMarkdownPreview from '../Markdown/GrowiMarkdownPreview';
import { isChatImageSrc } from './chatImagePolicy';
import ZoomableImage from '../common/ZoomableImage';
import { getStatusString } from '../../services/ConversionService';
import type { ImageUpscaleJob } from '../../services/ImageUpscaleService';
import type { Message, ToolTraceItem } from './chatTypes';
import type { ConversionJobRow } from './useConversionJobRows';
import { alwaysAllowKey, collapsedArguments } from './operationFollowUp';

/** An approval card's operation, as the server sent it. */
type PendingOperation = NonNullable<ToolTraceItem['pending_operation']>;

const latestThinkingLine = (text = '') => {
    const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const lines = normalized.split('\n');
    for (let index = lines.length - 1; index >= 0; index -= 1) {
        if (lines[index].trim()) return lines[index];
    }
    return lines[lines.length - 1] || '';
};

interface ThinkingStreamProps {
    message: Message;
    index: number;
    expanded: boolean;
    onToggle: (index: number) => void;
}

/** The message's thinking, one line until opened. Drawn when the trace has no thinking of its own. */
export const ThinkingStream: React.FC<ThinkingStreamProps> = ({ message, index, expanded, onToggle }) => {
    const { t } = useTranslation();
    const text = message.thinking || '';
    if (!text.trim()) return null;
    const displayText = expanded ? text.trimEnd() : latestThinkingLine(text);
    return (
        <div className="chat-panel"
            role="button"
            tabIndex={0}
            aria-expanded={expanded}
            aria-label={t('chat.thinking')}
            onClick={() => onToggle(index)}
            onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    onToggle(index);
                }
            }}
            style={{
                maxWidth: '100%',
                boxSizing: 'border-box',
                color: 'var(--text-primary)',
                background: 'var(--surface-hover)',
                border: '1px solid var(--border-color)',
                borderRadius: 'var(--radius-1)',
                padding: 'var(--space-3) var(--space-4)',
                fontSize: 'var(--text-2)',
                lineHeight: 'var(--leading-normal)',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                cursor: 'pointer',
                height: expanded ? undefined : 'calc(1.45em + 12px)',
                minHeight: 'calc(1.45em + 12px)',
                maxHeight: expanded ? '180px' : 'calc(1.45em + 12px)',
                overflow: expanded ? 'auto' : 'hidden',
                whiteSpace: expanded ? 'pre-wrap' : 'nowrap',
                textOverflow: expanded ? undefined : 'ellipsis',
                wordBreak: 'break-word',
                opacity: expanded ? 0.94 : 0.72,
                transition: 'opacity var(--duration-fast) var(--ease-standard), border-color var(--duration-fast) var(--ease-standard), background var(--duration-fast) var(--ease-standard)',
            }}
        >
            {displayText}
        </div>
    );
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
                <span style={{ color: 'var(--text-muted)', fontWeight: 'var(--weight-normal)' }}>{completed}/{todos.length}</span>
            </div>
            <ul className="chat-todo-list">
                {todos.map((item) => (
                    <li key={item.id} className={`chat-todo-item is-${item.status}`}>
                        {item.status === 'completed' ? <CircleCheck size={14} style={{ color: 'var(--success)' }} />
                            : item.status === 'in_progress' ? (message.isStreaming ? <Loader2 size={14} className="animate-spin" style={{ color: 'var(--info)' }} /> : <CircleDot size={14} style={{ color: 'var(--info)' }} />)
                                : item.status === 'cancelled' ? <CircleX size={14} style={{ color: 'var(--text-muted)' }} />
                                    : <Circle size={14} style={{ color: 'var(--text-muted)' }} />}
                        <span>{item.content}</span>
                    </li>
                ))}
            </ul>
        </div>
    );
};

interface ToolTraceViewProps {
    traces: ToolTraceItem[];
    /** Part of every panel's key, so each message keeps its own panels open. */
    messageIndex: number;
    isMobile: boolean;
    imageUpscaleJobs: ImageUpscaleJob[];
    conversionRows: { rowFor: (jobId: string) => ConversionJobRow };
    expandedTraceThinking: ReadonlySet<string>;
    expandedDiffs: ReadonlySet<string>;
    /** `run_code` sources, collapsed until asked for. */
    expandedCode: ReadonlySet<string>;
    expandedSubagents: ReadonlySet<string>;
    onToggleTraceThinking: (key: string) => void;
    onToggleDiff: (key: string) => void;
    onToggleCode: (key: string) => void;
    onToggleSubagent: (key: string) => void;
    onExecuteOperation: (operation: PendingOperation) => Promise<void>;
    onRejectOperation: (operation: PendingOperation) => void;
    /** "Always allow": the operation kind runs without a click for the rest of the page session. */
    onAllowKindAlways: (kind: string) => void;
    onOpenVideoAt: (uuid: string, seconds: number) => void;
}

const ToolTraceView: React.FC<ToolTraceViewProps> = ({
    traces,
    messageIndex,
    isMobile,
    imageUpscaleJobs,
    conversionRows,
    expandedTraceThinking,
    expandedDiffs,
    expandedCode,
    expandedSubagents,
    onToggleTraceThinking,
    onToggleDiff,
    onToggleCode,
    onToggleSubagent,
    onExecuteOperation,
    onRejectOperation,
    onAllowKindAlways,
    onOpenVideoAt,
}) => {
    const { t } = useTranslation();
    if (!traces || traces.length === 0) return null;
    const settledCallIds = new Set(
        traces
            .filter((trace) => trace.call_id && (trace.type === 'tool_result' || trace.type === 'tool_error'))
            .map((trace) => trace.call_id as string)
    );

    const renderTraceThinking = (trace: ToolTraceItem, traceIndex: number) => {
        const text = trace.content || '';
        if (!text.trim()) return null;
        const key = `${messageIndex}:${traceIndex}`;
        const expanded = expandedTraceThinking.has(key);
        const displayText = expanded ? text.trimEnd() : latestThinkingLine(text);
        return (
            <div className="chat-panel"
                key={`thinking-${trace.step ?? 'x'}-${traceIndex}`}
                role="button"
                tabIndex={0}
                aria-expanded={expanded}
                aria-label={t('chat.thinking')}
                onClick={() => onToggleTraceThinking(key)}
                onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        onToggleTraceThinking(key);
                    }
                }}
                style={{
                    maxWidth: '100%',
                    boxSizing: 'border-box',
                    color: 'var(--text-primary)',
                    background: 'var(--surface-hover)',
                    border: '1px solid var(--border-color)',
                    borderRadius: 'var(--radius-2)',
                    padding: 'var(--space-3) var(--space-4)',
                    fontSize: 'var(--text-2)',
                    lineHeight: 'var(--leading-normal)',
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                    cursor: 'pointer',
                    maxHeight: expanded ? '180px' : 'calc(1.45em + 12px)',
                    overflow: expanded ? 'auto' : 'hidden',
                    whiteSpace: expanded ? 'pre-wrap' : 'nowrap',
                    textOverflow: expanded ? undefined : 'ellipsis',
                    wordBreak: 'break-word',
                    opacity: expanded ? 0.94 : 0.72,
                    transition: 'opacity var(--duration-fast) var(--ease-standard), border-color var(--duration-fast) var(--ease-standard), background var(--duration-fast) var(--ease-standard)',
                }}
            >
                <span style={{ color: 'var(--text-secondary)', fontWeight: 'var(--weight-bold)', marginRight: 'var(--space-4)' }}>
                    {t('chat.thinking')}
                </span>
                {displayText}
            </div>
        );
    };

    const renderAssistantText = (trace: ToolTraceItem, traceIndex: number) => {
        const content = trace.content || '';
        if (!content.trim()) return null;
        return (
            <div
                key={`assistant-text-${trace.step ?? 'x'}-${traceIndex}`}
                style={{
                    borderRadius: 'var(--radius-3)',
                    border: `1px ${trace.discarded ? 'dashed' : 'solid'} var(--border-color)`,
                    background: 'var(--surface-color)',
                    padding: 'var(--space-4)',
                    color: 'var(--text-primary)',
                    fontSize: 'var(--text-3)',
                    lineHeight: 'var(--leading-normal)',
                }}
            >
                {trace.discarded && (
                    <div style={{ marginBottom: 'var(--space-3)', color: 'var(--text-muted)', fontSize: 'var(--text-2)' }}>
                        {t(`chat.discardedReply.${trace.discarded}`, { defaultValue: t('chat.discardedReply.default') })}
                    </div>
                )}
                <GrowiMarkdownPreview content={content} normalizeMathDelimiters zoomableMedia allowImageSrc={isChatImageSrc} />
            </div>
        );
    };

    const renderInlineProgress = (trace: ToolTraceItem) => {
        const imageUpscaleTool = trace.tool === 'image_upscale';
        const mediaTool = trace.tool.startsWith('yt_dlp') || trace.tool.startsWith('ffmpeg') || imageUpscaleTool;
        if (!mediaTool) return null;
        // 未承認の pending 操作は承認カード側で状態を表すため、進捗バーは出さない
        if (trace.pending_operation) return null;
        const trackedImageUpscaleJob = imageUpscaleTool && trace.job_id
            ? imageUpscaleJobs.find((item) => item.id === trace.job_id)
            : undefined;
        const trackedImageUpscaleStatus = trackedImageUpscaleJob ? getStatusString(trackedImageUpscaleJob.status) : undefined;
        const trackedImageUpscaleDetail = trackedImageUpscaleJob?.stage_detail || trackedImageUpscaleJob?.stage || undefined;
        const isImageUpscaleRunning = imageUpscaleTool
            && (
                trace.type === 'tool_start'
                || trackedImageUpscaleStatus === 'Pending'
                || trackedImageUpscaleStatus === 'Running'
            );
        const isRunning = trace.type === 'tool_start'
            || (imageUpscaleTool && isImageUpscaleRunning);
        if (trace.type === 'tool_start' && trace.call_id && settledCallIds.has(trace.call_id)) return null;
        const isError = trace.type === 'tool_error'
            || (imageUpscaleTool && trackedImageUpscaleStatus === 'Failed');
        // 追跡中のジョブが無い tool_result (パネルからクリア済み・ジョブ期限切れ)
        // は完了扱いにする。さもないと「実行中」表示に退行する。
        const isCompleted = imageUpscaleTool
            ? (trackedImageUpscaleStatus === 'Completed'
                || (trace.type === 'tool_result' && !trackedImageUpscaleJob))
            : trace.type === 'tool_result';
        const percent = imageUpscaleTool
            ? Math.max(0, Math.min(100, trackedImageUpscaleJob?.progress ?? (isRunning ? 35 : 100)))
            : (isRunning ? 35 : 100);
        const progressLabel = imageUpscaleTool
            ? (isRunning
                ? t('chat.progress.imageUpscaleStarting')
                : isError
                    ? t('chat.progress.failed')
                    : isCompleted
                        ? t('chat.progress.completed')
                        : t('chat.progress.imageUpscaleRunning'))
            : (isRunning
                ? t(trace.tool.startsWith('yt_dlp') ? 'chat.progress.ytdlpRunning' : 'chat.progress.ffmpegStarting')
                : isError
                    ? t('chat.progress.failed')
                    : t('chat.progress.completed'));
        return (
            <div style={{ marginTop: 'var(--space-4)' }}>
                <div className="ai-tool-progress-track">
                    <div
                        className={isRunning && trace.type === 'tool_start' && !imageUpscaleTool ? 'ai-tool-progress-bar is-indeterminate' : ''}
                        style={{
                            width: isRunning && !imageUpscaleTool ? '45%' : `${percent}%`,
                            height: '100%',
                            borderRadius: 'var(--radius-pill)',
                            background: isError ? 'var(--danger-solid)' : isCompleted ? 'var(--success-solid)' : 'var(--info-solid)',
                        }}
                    />
                </div>
                <div style={{ marginTop: 'var(--space-2)', color: 'var(--text-muted)' }}>
                    {imageUpscaleTool && trackedImageUpscaleDetail
                        ? trackedImageUpscaleDetail
                        : progressLabel}
                </div>
            </div>
        );
    };

    const renderFfmpegJobs = (trace: ToolTraceItem) => {
        if (!trace.jobs || trace.jobs.length === 0) return null;
        return (
            <div style={{ marginTop: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', width: '100%', minWidth: 0 }}>
                {trace.jobs.map((job) => {
                    const jobId = String(job.job_id || job.id || '');
                    const row = conversionRows.rowFor(jobId);
                    const status = row.kind === 'known' ? row.status : '';
                    const progress = row.kind === 'known' ? row.progress : 0;
                    const failed = status === 'Failed' || status === 'Cancelled';
                    const complete = status === 'Completed';
                    return (
                        <div
                            key={jobId || `${job.source_path || job.source_label}-${job.target_format}`}
                            style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', minWidth: 0 }}
                        >
                            <div
                                style={{
                                    display: 'flex',
                                    justifyContent: 'space-between',
                                    gap: 'var(--space-4)',
                                    color: 'var(--text-muted)',
                                    width: '100%',
                                    minWidth: 0,
                                    alignItems: 'baseline',
                                }}
                            >
                                <span className="ui-text-ellipsis" style={{ flex: 1, minWidth: 0 }}>
                                    {job.source_path || job.source_label || t('chat.progress.ffmpegJob')}
                                </span>
                                <span style={{ whiteSpace: 'nowrap' }}>
                                    {row.kind === 'known'
                                        ? `${status} · ${Math.round(progress)}%`
                                        : row.kind === 'gone'
                                            ? t('chat.progress.jobGone')
                                            : t('chat.progress.jobChecking')}
                                </span>
                            </div>
                            <div className="ai-tool-progress-track">
                                <div
                                    style={{
                                        width: `${complete || row.kind === 'gone' ? 100 : progress}%`,
                                        height: '100%',
                                        borderRadius: 'var(--radius-pill)',
                                        background: failed
                                            ? 'var(--danger-solid)'
                                            : complete
                                                ? 'var(--success-solid)'
                                                : row.kind === 'gone'
                                                    ? 'var(--border-strong)'
                                                    : 'var(--info-solid)',
                                        transition: 'width var(--duration-base) var(--ease-standard)',
                                    }}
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
        const expanded = expandedDiffs.has(key);
        const limit = 8;
        const shown = expanded ? lines : lines.slice(0, limit);
        const lineClass = (line: string) => (
            line.startsWith('+') ? 'chat-diff-line--add'
                : line.startsWith('-') ? 'chat-diff-line--del'
                    : (line.startsWith('@@') || line.startsWith('...')) ? 'chat-diff-line--hunk'
                        : ''
        );
        return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', color: 'var(--text-muted)', fontSize: 'var(--text-2)' }}>
                    <span>{t('chat.operations.diff')}</span>
                    {(typeof added === 'number' || typeof removed === 'number') && (
                        <span>{t('chat.operations.lineCounts', { added: added ?? 0, removed: removed ?? 0 })}</span>
                    )}
                    {lines.length > limit && (
                        <button
                            type="button"
                            className="ui-quiet-action"
                            onClick={() => onToggleDiff(key)}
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
        const expanded = expandedDiffs.has(key);
        const collapsed = collapsedArguments(text);
        return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', color: 'var(--text-muted)', fontSize: 'var(--text-2)' }}>
                    <span>{t('chat.operations.arguments')}</span>
                    {collapsed !== null && (
                        <button
                            type="button"
                            className="ui-quiet-action"
                            onClick={() => onToggleDiff(key)}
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
        const autoLabel = trace.auto_approved === 'full_access'
            ? t('chat.operations.autoFull')
            : trace.auto_approved === 'always'
                ? t('chat.operations.autoAlways')
                : '';
        const diffKey = `${messageIndex}:${traceIndex}:${trace.agent_id || 'main'}:diff`;
        const argumentsKey = `${messageIndex}:${traceIndex}:${trace.agent_id || 'main'}:arguments`;

        return (
            <div
                style={{
                    marginTop: 'var(--space-4)',
                    borderRadius: 'var(--radius-2)',
                    border: '1px solid var(--warning-border)',
                    background: 'var(--warning-soft)',
                    padding: 'var(--space-4)',
                    color: 'var(--text-primary)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 'var(--space-3)',
                }}
            >
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', fontWeight: 'var(--weight-bold)' }}>
                    {busy ? <Loader2 size={13} className="animate-spin" /> : executed ? <Check size={13} /> : <AlertTriangle size={13} />}
                    <span>
                        {executed
                            ? t('chat.operations.executed')
                            : rejected
                                ? t('chat.operations.rejected')
                                : busy
                                    ? t('chat.operations.executing')
                                    : t('chat.operations.pending')}
                    </span>
                    {autoLabel && (
                        <span style={{ color: 'var(--text-muted)', fontWeight: 'var(--weight-normal)' }}>· {autoLabel}</span>
                    )}
                </div>
                {(previewSummary || trace.operation_summary) && (
                    <div style={{ color: 'var(--text-muted)', overflowWrap: 'anywhere' }}>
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
                    <div style={{ color: 'var(--warning)' }}>{warning}</div>
                )}
                {operation?.target?.path && (
                    <div style={{ color: 'var(--text-muted)', overflowWrap: 'anywhere' }}>
                        {t('chat.operations.target')}: {operation.target.path}
                    </div>
                )}
                {trace.operation_error && (
                    <div style={{ color: 'var(--danger)', overflowWrap: 'anywhere' }}>{trace.operation_error}</div>
                )}
                {result?.target?.path && (
                    <div style={{ color: 'var(--text-muted)', overflowWrap: 'anywhere' }}>
                        {t('chat.operations.resultPath')}: {result.target.path}
                    </div>
                )}
                {operation && status === 'pending' && nested && (
                    <div style={{ color: 'var(--text-muted)' }}>{t('chat.operations.nestedPending')}</div>
                )}
                {operation && status === 'pending' && !nested && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-4)' }}>
                        <button
                            type="button"
                            onClick={() => void onExecuteOperation(operation)}
                            style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 'var(--space-3)',
                                border: '1px solid var(--success-border)',
                                background: 'var(--success-soft)',
                                color: 'var(--success)',
                                borderRadius: 'var(--radius-2)',
                                padding: 'var(--space-3) var(--space-4)',
                                cursor: 'pointer',
                                fontSize: 'var(--text-2)',
                            }}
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
                                style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 'var(--space-3)',
                                    border: '1px solid var(--info-border)',
                                    background: 'var(--info-soft)',
                                    color: 'var(--info)',
                                    borderRadius: 'var(--radius-2)',
                                    padding: 'var(--space-3) var(--space-4)',
                                    cursor: 'pointer',
                                    fontSize: 'var(--text-2)',
                                }}
                            >
                                <ShieldCheck size={13} />
                                {t('chat.operations.alwaysAllow')}
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={() => onRejectOperation(operation)}
                            style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 'var(--space-3)',
                                border: '1px solid var(--border-color)',
                                background: 'var(--surface-color)',
                                color: 'var(--text-muted)',
                                borderRadius: 'var(--radius-2)',
                                padding: 'var(--space-3) var(--space-4)',
                                cursor: 'pointer',
                                fontSize: 'var(--text-2)',
                            }}
                        >
                            <X size={13} />
                            {t('chat.operations.reject')}
                        </button>
                    </div>
                )}
            </div>
        );
    };

    // What `run_code` did: the Python it ran, what that printed, and the
    // pictures it left (chat-code-execution-2026-09-24.md). The source is
    // collapsed by default -- the answer is usually the chart, and the
    // code is there for whoever wants to check the arithmetic.
    const renderRunCode = (trace: ToolTraceItem, traceIndex: number) => {
        if (trace.tool !== 'run_code') return null;
        const figures = trace.figures ?? [];
        if (!trace.code && !trace.content && figures.length === 0) return null;
        const key = `${messageIndex}:${traceIndex}:${trace.agent_id || 'main'}:code`;
        const expanded = expandedCode.has(key);
        return (
            <div style={{ marginTop: 'var(--space-3)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', minWidth: 0 }}>
                {trace.code && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', color: 'var(--text-muted)' }}>
                            <Code2 size={13} />
                            <span>{t('chat.runCode.source')}</span>
                            <button
                                type="button"
                                className="ui-quiet-action"
                                onClick={() => onToggleCode(key)}
                                aria-expanded={expanded}
                            >
                                {expanded ? t('chat.runCode.hideSource') : t('chat.runCode.showSource')}
                            </button>
                        </div>
                        {expanded && <pre className="chat-code-source">{trace.code}</pre>}
                    </div>
                )}
                {trace.content && trace.type !== 'tool_start' && (
                    <pre className="chat-code-output">{trace.content}</pre>
                )}
                {figures.length > 0 && (
                    <div className="chat-code-figures">
                        {/* A tap opens the figure full screen; a modified click
                            still opens it in a new tab, as the link always did. */}
                        {figures.map((figure) => (
                            <ZoomableImage
                                key={figure.id}
                                className="chat-code-figure"
                                href={api.chatAttachment(figure.id)}
                                src={api.chatAttachment(figure.id)}
                                alt={figure.name}
                                loading="lazy"
                            >
                                <div className="chat-code-figure-caption">{figure.name}</div>
                            </ZoomableImage>
                        ))}
                    </div>
                )}
            </div>
        );
    };

    // `video_frames`: the stills the model looked at, each labelled with
    // its moment. A still from a stored video opens the video there.
    const renderVideoFrames = (trace: ToolTraceItem) => {
        if (trace.tool !== 'video_frames' || !trace.figures || trace.figures.length === 0) return null;
        return (
            <div className="chat-frame-grid">
                {trace.figures.map((figure) => {
                    const content = (
                        <>
                            <img src={api.chatAttachment(figure.id)} alt={figure.name} loading="lazy" />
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
                            href={api.chatAttachment(figure.id)}
                            src={api.chatAttachment(figure.id)}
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
            <div className="chat-image-results" style={{ marginTop: 'var(--space-4)', display: 'flex', flexDirection: 'column', width: '100%', minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', color: 'var(--text-muted)', fontSize: 'var(--text-2)', fontWeight: 'var(--weight-bold)' }}>
                    <ImageIcon size={13} />
                    <span>{t('chat.toolTrace.images')}</span>
                </div>
                <div className="chat-image-grid" style={{ display: 'grid', width: '100%', minWidth: 0 }}>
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
                                style={{
                                    display: 'flex',
                                    flexDirection: 'column',
                                    textDecoration: 'none',
                                    color: 'inherit',
                                    border: '1px solid var(--border-strong)',
                                    borderRadius: 'var(--radius-2)',
                                    background: 'var(--surface-hover)',
                                    overflow: 'hidden',
                                    minWidth: 0,
                                    width: '100%',
                                }}
                            >
                                <div className="chat-image-frame" style={{ position: 'relative', background: 'var(--surface-color)' }}>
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
                                            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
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
                                            style={{
                                                position: 'absolute',
                                                right: '8px',
                                                top: '8px',
                                                display: 'inline-flex',
                                                alignItems: 'center',
                                                justifyContent: 'center',
                                                borderRadius: 'var(--radius-pill)',
                                                padding: 'var(--space-2)',
                                                // On the thumbnail's own pixels, so it is pinned across
                                                // themes: the picture behind it does not lighten.
                                                background: 'var(--on-media-plate)',
                                                color: 'var(--on-media-text)',
                                            }}
                                            >
                                            <ExternalLink size={isMobile ? 10 : 11} />
                                        </div>
                                    )}
                                </div>
                                {!isMobile && (
                                    <div style={{ padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-1)', minWidth: 0 }}>
                                        <div style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-bold)', color: 'var(--text-primary)', overflowWrap: 'anywhere', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                                            {title}
                                        </div>
                                        {(image.engine || image.category) && (
                                            <div style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', overflowWrap: 'anywhere' }}>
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
        const key = `${messageIndex}:${traceIndex}:${trace.agent_id || 'agent'}`;
        const expanded = expandedSubagents.has(key);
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
                    onClick={() => onToggleSubagent(key)}
                    aria-expanded={expanded}
                >
                    {status === 'running' ? <Loader2 size={13} className="animate-spin" /> : <Bot size={13} />}
                    <span className="chat-subagent-title">{trace.label || info?.description || t('chat.subagent.title')}</span>
                    <span className="chat-subagent-meta">
                        {[
                            info?.model_label,
                            info?.agent,
                            typeof info?.steps === 'number'
                                ? t('chat.subagent.steps', { steps: info.steps, calls: info.tool_calls ?? children.length })
                                : (children.length > 0 ? t('chat.subagent.steps', { steps: '…', calls: children.length }) : ''),
                            typeof trace.duration_ms === 'number' ? `${trace.duration_ms} ms` : '',
                        ].filter(Boolean).join(' · ')}
                    </span>
                    <span className="chat-subagent-status">{statusLabel}</span>
                    {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                </button>
                {expanded && (
                    <div className="chat-subagent-body">
                        {children.length > 0 && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', minWidth: 0 }}>
                                {children.map((child, childIndex) => renderTraceItem(child, childIndex, true))}
                            </div>
                        )}
                        {info?.report && (
                            <div className="chat-subagent-report">
                                <GrowiMarkdownPreview content={info.report} normalizeMathDelimiters zoomableMedia allowImageSrc={isChatImageSrc} />
                            </div>
                        )}
                        {info?.error && (
                            <div style={{ color: 'var(--danger)', overflowWrap: 'anywhere' }}>{info.error}</div>
                        )}
                    </div>
                )}
            </div>
        );
    };

    const renderTraceItem = (trace: ToolTraceItem, traceIndex: number, nested: boolean): React.ReactNode => {
                if (trace.type === 'thinking') {
                    return renderTraceThinking(trace, traceIndex);
                }
                if (trace.type === 'assistant_text') {
                    return renderAssistantText(trace, traceIndex);
                }
                if (trace.type === 'subagent') {
                    return renderSubagent(trace, traceIndex);
                }
                const tone = trace.type === 'tool_error'
                    ? {
                        border: 'var(--danger-border)',
                        background: 'var(--danger-soft)',
                        color: 'var(--danger)',
                    }
                    : trace.type === 'tool_result'
                        ? {
                            border: 'var(--success-border)',
                            background: 'var(--success-soft)',
                            color: 'var(--success)',
                        }
                        : {
                            border: 'var(--info-border)',
                            background: 'var(--info-soft)',
                            color: 'var(--info)',
                        };

                return (
                    <div
                        key={`${trace.tool}-${trace.type}-${traceIndex}`}
                        style={{
                            width: '100%',
                            minWidth: 0,
                            borderRadius: 'var(--radius-2)',
                            border: `1px solid ${tone.border}`,
                            background: tone.background,
                            padding: 'var(--space-4)',
                            color: tone.color,
                            fontSize: 'var(--text-2)',
                            lineHeight: 'var(--leading-normal)',
                        }}
                    >
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-4)', alignItems: 'center', width: '100%', minWidth: 0, flexWrap: 'wrap' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', minWidth: 0, flex: '1 1 0' }}>
                                <span style={{ fontWeight: 'var(--weight-bold)' }}>{trace.label || trace.tool}</span>
                                {trace.detail && (
                                    <span style={{ color: 'var(--text-muted)', overflowWrap: 'anywhere', minWidth: 0 }}>{trace.detail}</span>
                                )}
                            </div>
                            {typeof trace.duration_ms === 'number' && (
                                <span style={{ color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{trace.duration_ms} ms</span>
                            )}
                        </div>
                        {trace.summary && (
                            <div style={{ marginTop: 'var(--space-2)', color: 'var(--text-primary)' }}>{trace.summary}</div>
                        )}
                        {trace.type === 'tool_start' && trace.progress && !(trace.call_id && settledCallIds.has(trace.call_id)) && (
                            <div className="chat-tool-progress-line">
                                <Loader2 size={12} className="animate-spin" />
                                <span>{trace.progress}</span>
                            </div>
                        )}
                        {trace.error && (
                            <div style={{ marginTop: 'var(--space-2)', color: 'var(--danger)' }}>{trace.error}</div>
                        )}
                        {renderRunCode(trace, traceIndex)}
                        {renderVideoFrames(trace)}
                        {renderSearchImages(trace)}
                        {!nested && renderInlineProgress(trace)}
                        {renderFfmpegJobs(trace)}
                        {renderPendingOperation(trace, traceIndex, nested)}
                        {trace.tool.startsWith('yt_dlp_download') && trace.uploaded_count !== undefined && trace.type === 'tool_result' && (
                            <div style={{ marginTop: 'var(--space-3)', color: 'var(--text-muted)' }}>
                                {t('chat.progress.savedFiles', { count: trace.uploaded_count })}
                            </div>
                        )}
                        {(trace.source_path || trace.source_label || trace.target_format || typeof trace.save_to_storage === 'boolean' || (trace.tool === 'image_upscale' && (trace.job_id || trace.model_id || trace.scale || trace.output_filename))) && (
                            <div style={{ marginTop: 'var(--space-3)', display: 'flex', flexDirection: 'column', gap: 'var(--space-1)', color: 'var(--text-muted)' }}>
                                {trace.tool === 'image_upscale' && (trace.job_id || trace.model_id || trace.scale || trace.output_filename) && (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)' }}>
                                        <div style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-bold)', color: 'var(--text-primary)' }}>
                                            {t('chat.progress.imageUpscaleJob')}
                                        </div>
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
                                    </div>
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
                                {trace.download_ready && trace.download_url && (
                                    <a
                                        href={trace.download_url}
                                        target="_blank"
                                        rel="noreferrer"
                                        style={{
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            gap: 'var(--space-2)',
                                            color: 'var(--text-primary)',
                                            textDecoration: 'none',
                                            width: 'fit-content',
                                        }}
                                    >
                                        <ExternalLink size={12} />
                                        {t('chat.toolTrace.download')}
                                    </a>
                                )}
                            </div>
                        )}
                    </div>
                );
    };

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', marginBottom: 'var(--space-4)', width: '100%', minWidth: 0 }}>
            {traces.map((trace, traceIndex) => renderTraceItem(trace, traceIndex, false))}
        </div>
    );
};

export default ToolTraceView;
