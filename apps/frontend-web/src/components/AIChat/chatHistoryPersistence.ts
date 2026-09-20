import type { ChatAttachment, Message, PresentedFileItem, SearchImageItem, SubagentInfo, TodoItem, ToolTraceItem } from './chatTypes';
import { MAX_PERSISTED_ATTACHMENT_DATA_URL_CHARS } from './chatAttachments';
import { randomUUID } from '../../utils/randomId';

/**
 * Shrinking a conversation down to what is worth keeping in local storage,
 * and building it back up on load.
 *
 * Storage is finite, so the sanitizers run in two modes: normal, and
 * `aggressive` for when the first pass still did not fit. Everything here is
 * a pure transform between the in-memory shape and the persisted one.
 */

export type PersistedChatAttachment = {
    id?: string;
    kind: 'image' | 'text' | 'document';
    name: string;
    mime: string;
    size: number;
    content?: string;
    dataUrl?: string;
    truncated?: boolean;
};

export type PersistedPresentedFileItem = PresentedFileItem;

export type PersistedHistoryJobItem = {
    job_id?: string;
    id?: string;
    source_path?: string;
    source_label?: string;
    target_format?: string;
    save_to_storage?: boolean;
};

export type PersistedOperationPreview = {
    summary?: string;
    warning?: string;
    diff?: string;
    added_lines?: number;
    removed_lines?: number;
};

export type PersistedPendingOperation = {
    kind?: string;
    arguments?: Record<string, unknown>;
    target?: {
        path?: string;
    };
    preview?: PersistedOperationPreview;
};

export type PersistedOperationResult = {
    target?: {
        path?: string;
    };
};

export type PersistedSearchImageItem = {
    title?: string;
    image_url: string;
    thumbnail_url: string;
    page_url?: string;
    engine?: string;
    category?: string;
};

export type PersistedToolTraceItem = {
    type: 'thinking' | 'assistant_text' | 'tool_start' | 'tool_result' | 'tool_error' | 'subagent';
    tool: string;
    call_id?: string;
    step?: number;
    agent_id?: string;
    auto_approved?: string;
    subagent?: SubagentInfo;
    children?: PersistedToolTraceItem[];
    label?: string;
    detail?: string;
    content?: string;
    summary?: string;
    error?: string;
    duration_ms?: number;
    source_count?: number;
    file_count?: number;
    unit_count?: number;
    mode?: string;
    job_id?: string;
    source_uuid?: string;
    source_path?: string;
    source_label?: string;
    model_id?: string;
    scale?: number;
    output_filename?: string;
    target_format?: string;
    save_to_storage?: boolean;
    status_url?: string;
    download_url?: string;
    download_ready?: boolean;
    jobs?: PersistedHistoryJobItem[];
    uploaded_count?: number;
    pending_operation?: PersistedPendingOperation;
    operation_result?: PersistedOperationResult;
    operation_status?: ToolTraceItem['operation_status'];
    operation_error?: string;
    operation_summary?: string;
    images?: PersistedSearchImageItem[];
};

export type PersistedChatMessage = {
    role: Message['role'];
    content: string;
    thinking?: string;
    context?: string;
    attachments?: PersistedChatAttachment[];
    presentedFiles?: PersistedPresentedFileItem[];
    toolTrace?: PersistedToolTraceItem[];
    todos?: TodoItem[];
    isStreaming?: boolean;
};

export type PersistedChatHistory = {
    version: 1;
    messages: PersistedChatMessage[];
};

export const truncatePersistedText = (value: unknown, maxLength: number) => {
    if (typeof value !== 'string' || maxLength <= 0) return undefined;
    return value.length > maxLength ? value.slice(0, maxLength) : value;
};

export const persistHistoryText = (value: unknown, aggressive: boolean, maxLength: number) => {
    if (typeof value !== 'string') return undefined;
    return aggressive ? truncatePersistedText(value, maxLength) : value;
};

export const sanitizeHistoryJob = (job: Record<string, any>, aggressive: boolean): PersistedHistoryJobItem => ({
    job_id: persistHistoryText(job.job_id ?? job.id, aggressive, 128),
    id: persistHistoryText(job.id, aggressive, 128),
    source_path: persistHistoryText(job.source_path ?? job.source, aggressive, 256),
    source_label: persistHistoryText(job.source_label ?? job.source_path, aggressive, 256),
    target_format: persistHistoryText(job.target_format, aggressive, 64),
    save_to_storage: typeof job.save_to_storage === 'boolean' ? job.save_to_storage : undefined,
});

export const sanitizeHistoryPendingArguments = (operation: Record<string, any>, aggressive: boolean): Record<string, unknown> | undefined => {
    const kind = String(operation.kind || '');
    if (!kind.startsWith('yt_dlp') && kind !== 'ffmpeg_convert' && kind !== 'image_upscale') return undefined;

    const rawArguments = operation.arguments && typeof operation.arguments === 'object'
        ? operation.arguments as Record<string, any>
        : undefined;
    if (!rawArguments) return undefined;

    const sanitized: Record<string, unknown> = {};
    Object.entries(rawArguments).forEach(([key, value]) => {
        if (typeof value === 'string') {
            sanitized[key] = persistHistoryText(value, aggressive, 512);
            return;
        }
        if (typeof value === 'number' || typeof value === 'boolean' || value === null) {
            sanitized[key] = value;
            return;
        }
        if (Array.isArray(value)) {
            const items = value
                .slice(0, aggressive ? 6 : 12)
                .map((item) => {
                    if (typeof item === 'string') return persistHistoryText(item, aggressive, 512);
                    if (typeof item === 'number' || typeof item === 'boolean' || item === null) return item;
                    return undefined;
                })
                .filter((item) => item !== undefined);
            if (items.length > 0) sanitized[key] = items;
            return;
        }
        if (value && typeof value === 'object') {
            const nested: Record<string, unknown> = {};
            Object.entries(value as Record<string, any>).forEach(([nestedKey, nestedValue]) => {
                if (typeof nestedValue === 'string') {
                    nested[nestedKey] = persistHistoryText(nestedValue, aggressive, 256);
                    return;
                }
                if (typeof nestedValue === 'number' || typeof nestedValue === 'boolean' || nestedValue === null) {
                    nested[nestedKey] = nestedValue;
                }
            });
            if (Object.keys(nested).length > 0) sanitized[key] = nested;
        }
    });

    return Object.keys(sanitized).length > 0 ? sanitized : undefined;
};

export const sanitizeHistoryOperation = (operation: Record<string, any> | undefined, aggressive: boolean): PersistedPendingOperation | undefined => {
    if (!operation || typeof operation !== 'object') return undefined;
    const target = operation.target && typeof operation.target === 'object' ? operation.target as Record<string, any> : undefined;
    const preview = operation.preview && typeof operation.preview === 'object' ? operation.preview as Record<string, any> : undefined;
    const targetPath = persistHistoryText(target?.path, aggressive, 512);
    const summary = persistHistoryText(preview?.summary, aggressive, 512);
    const warning = persistHistoryText(preview?.warning, aggressive, 512);
    // The diff is the biggest part of a card; the aggressive pass drops it.
    const diff = aggressive ? undefined : truncatePersistedText(preview?.diff, 6000);
    const addedLines = typeof preview?.added_lines === 'number' ? preview.added_lines : undefined;
    const removedLines = typeof preview?.removed_lines === 'number' ? preview.removed_lines : undefined;
    const argumentsValue = sanitizeHistoryPendingArguments(operation, aggressive);
    const hasPreview = Boolean(summary || warning || diff || addedLines !== undefined || removedLines !== undefined);
    return {
        kind: persistHistoryText(operation.kind, aggressive, 64),
        ...(argumentsValue ? { arguments: argumentsValue } : {}),
        ...(targetPath ? { target: { path: targetPath } } : {}),
        ...(hasPreview ? {
            preview: {
                summary,
                warning,
                ...(diff ? { diff } : {}),
                ...(addedLines !== undefined ? { added_lines: addedLines } : {}),
                ...(removedLines !== undefined ? { removed_lines: removedLines } : {}),
            },
        } : {}),
    };
};

const sanitizeHistorySubagent = (info: SubagentInfo | undefined, aggressive: boolean): SubagentInfo | undefined => {
    if (!info) return undefined;
    return {
        description: persistHistoryText(info.description, aggressive, 160) || '',
        agent: persistHistoryText(info.agent, aggressive, 32) || 'explore',
        model_id: persistHistoryText(info.model_id, aggressive, 128) || '',
        model_label: persistHistoryText(info.model_label, aggressive, 128) || '',
        // A reload cannot resume a run that was still going.
        status: info.status === 'running' ? 'error' : info.status,
        report: persistHistoryText(info.report, aggressive, 2000),
        steps: typeof info.steps === 'number' ? info.steps : undefined,
        tool_calls: typeof info.tool_calls === 'number' ? info.tool_calls : undefined,
        error: persistHistoryText(info.error, aggressive, 256),
        pending: info.pending ? true : undefined,
    };
};

export const sanitizeHistoryOperationResult = (operationResult: Record<string, any> | undefined, aggressive: boolean): PersistedOperationResult | undefined => {
    if (!operationResult || typeof operationResult !== 'object') return undefined;
    const target = operationResult.target && typeof operationResult.target === 'object' ? operationResult.target as Record<string, any> : undefined;
    const targetPath = persistHistoryText(target?.path, aggressive, 512);
    return targetPath ? { target: { path: targetPath } } : undefined;
};

export const sanitizeHistoryToolTrace = (trace: ToolTraceItem, aggressive: boolean): PersistedToolTraceItem => ({
    type: trace.type,
    tool: persistHistoryText(trace.tool, aggressive, 128) || 'tool',
    call_id: persistHistoryText(trace.call_id, aggressive, 128),
    step: typeof trace.step === 'number' ? trace.step : undefined,
    agent_id: persistHistoryText(trace.agent_id, aggressive, 64),
    auto_approved: persistHistoryText(trace.auto_approved, aggressive, 32),
    subagent: sanitizeHistorySubagent(trace.subagent, aggressive),
    children: Array.isArray(trace.children) && trace.children.length > 0
        ? trace.children.slice(0, aggressive ? 8 : 40).map((child) => sanitizeHistoryToolTrace(child, aggressive))
        : undefined,
    label: persistHistoryText(trace.label, aggressive, 128),
    detail: persistHistoryText(trace.detail, aggressive, 256),
    content: persistHistoryText(trace.content, aggressive, trace.type === 'thinking' ? 4000 : 2000),
    summary: persistHistoryText(trace.summary, aggressive, 256),
    error: persistHistoryText(trace.error, aggressive, 256),
    duration_ms: typeof trace.duration_ms === 'number' ? trace.duration_ms : undefined,
    source_count: typeof trace.source_count === 'number' ? trace.source_count : undefined,
    file_count: typeof trace.file_count === 'number' ? trace.file_count : undefined,
    unit_count: typeof trace.unit_count === 'number' ? trace.unit_count : undefined,
    mode: persistHistoryText(trace.mode, aggressive, 64),
    job_id: persistHistoryText(trace.job_id, aggressive, 128),
    source_uuid: persistHistoryText(trace.source_uuid, aggressive, 128),
    source_path: persistHistoryText(trace.source_path, aggressive, 256),
    source_label: persistHistoryText(trace.source_label, aggressive, 256),
    model_id: persistHistoryText(trace.model_id, aggressive, 256),
    scale: typeof trace.scale === 'number' ? trace.scale : undefined,
    output_filename: persistHistoryText(trace.output_filename, aggressive, 256),
    target_format: persistHistoryText(trace.target_format, aggressive, 64),
    save_to_storage: typeof trace.save_to_storage === 'boolean' ? trace.save_to_storage : undefined,
    status_url: persistHistoryText(trace.status_url, aggressive, 256),
    download_url: persistHistoryText(trace.download_url, aggressive, 256),
    download_ready: typeof trace.download_ready === 'boolean' ? trace.download_ready : undefined,
    jobs: Array.isArray(trace.jobs)
        ? trace.jobs.slice(0, aggressive ? 6 : 24).map((job) => sanitizeHistoryJob(job, aggressive))
        : undefined,
    uploaded_count: typeof trace.uploaded_count === 'number' ? trace.uploaded_count : undefined,
    pending_operation: sanitizeHistoryOperation(trace.pending_operation, aggressive),
    operation_result: sanitizeHistoryOperationResult(trace.operation_result, aggressive),
    operation_status: trace.operation_status || (trace.pending_operation ? 'pending' : trace.operation_result ? 'executed' : undefined),
    operation_error: persistHistoryText(trace.operation_error, aggressive, 256),
    operation_summary: persistHistoryText(trace.operation_summary, aggressive, 256),
    images: Array.isArray(trace.images)
        ? trace.images.slice(0, aggressive ? 6 : 24).map((image: SearchImageItem) => ({
            title: persistHistoryText(image.title, aggressive, 160),
            image_url: persistHistoryText(image.image_url, aggressive, 512) || '',
            thumbnail_url: persistHistoryText(image.thumbnail_url, aggressive, 512) || persistHistoryText(image.image_url, aggressive, 512) || '',
            page_url: persistHistoryText(image.page_url, aggressive, 512),
            engine: persistHistoryText(image.engine, aggressive, 64),
            category: persistHistoryText(image.category, aggressive, 64),
        })).filter((image) => Boolean(image.image_url || image.thumbnail_url))
        : undefined,
});

export const sanitizeHistoryAttachment = (attachment: ChatAttachment, aggressive: boolean): PersistedChatAttachment => {
    // aggressive mode is the last-resort fallback when the whole history
    // exceeds MAX_PERSISTED_HISTORY_CHARS: keep metadata, drop payloads.
    const content = attachment.kind === 'text' && !aggressive
        ? attachment.content
        : undefined;
    const dataUrl = attachment.kind !== 'text'
        && !aggressive
        && typeof attachment.dataUrl === 'string'
        && attachment.dataUrl.startsWith('data:')
        && attachment.dataUrl.length <= MAX_PERSISTED_ATTACHMENT_DATA_URL_CHARS
        ? attachment.dataUrl
        : undefined;
    return {
        id: attachment.id,
        kind: attachment.kind,
        name: attachment.name,
        mime: attachment.mime,
        size: attachment.size,
        content,
        dataUrl,
        truncated: attachment.truncated,
    };
};

export const sanitizeHistoryMessage = (message: Message, aggressive: boolean): PersistedChatMessage => ({
    role: message.role,
    content: persistHistoryText(message.content, aggressive, 8000) || '',
    thinking: persistHistoryText(message.thinking, aggressive, 4000),
    context: persistHistoryText(message.context, aggressive, 1200),
    attachments: message.attachments && message.attachments.length > 0
        ? message.attachments.map((attachment) => sanitizeHistoryAttachment(attachment, aggressive))
        : undefined,
    presentedFiles: message.presentedFiles && message.presentedFiles.length > 0
        ? message.presentedFiles.map((file) => ({
            path: persistHistoryText(file.path, aggressive, 512) || '',
            filename: persistHistoryText(file.filename, aggressive, 256) || '',
            uuid: persistHistoryText(file.uuid, aggressive, 128),
            kind: persistHistoryText(file.kind, aggressive, 64),
            size: typeof file.size === 'number' ? file.size : undefined,
            note: persistHistoryText(file.note, aggressive, 256),
            mime: persistHistoryText(file.mime, aggressive, 128),
            is_dir: typeof file.is_dir === 'boolean' ? file.is_dir : undefined,
        }))
        : undefined,
    toolTrace: message.toolTrace && message.toolTrace.length > 0
        ? message.toolTrace.slice(0, aggressive ? 12 : 100).map((trace) => sanitizeHistoryToolTrace(trace, aggressive))
        : undefined,
    todos: message.todos && message.todos.length > 0
        ? message.todos.slice(0, 30).map((item) => ({
            id: persistHistoryText(item.id, aggressive, 64) || 'todo',
            content: persistHistoryText(item.content, aggressive, 200) || '',
            status: item.status,
            ...(item.priority ? { priority: item.priority } : {}),
        }))
        : undefined,
    isStreaming: message.isStreaming ? true : undefined,
});

export const buildPersistedChatHistory = (messages: Message[], aggressive: boolean): PersistedChatHistory => ({
    version: 1,
    messages: messages.map((message) => sanitizeHistoryMessage(message, aggressive)),
});

export const hydratePersistedToolTrace = (trace: PersistedToolTraceItem): ToolTraceItem => ({
    ...trace,
    children: Array.isArray(trace.children) && trace.children.length > 0
        ? trace.children.map((child) => hydratePersistedToolTrace(child))
        : undefined,
    operation_status: trace.operation_status || (trace.pending_operation ? 'pending' : trace.operation_result ? 'executed' : undefined),
});

export const hydratePersistedMessage = (message: PersistedChatMessage): Message => ({
    role: message.role,
    content: message.content || '',
    thinking: message.thinking,
    context: message.context,
    attachments: message.attachments && message.attachments.length > 0
        ? message.attachments.map((attachment) => ({
            id: attachment.id || randomUUID(),
            kind: attachment.kind,
            name: attachment.name || 'Attachment',
            mime: attachment.mime || 'application/octet-stream',
            size: typeof attachment.size === 'number' ? attachment.size : 0,
            content: attachment.content,
            dataUrl: typeof attachment.dataUrl === 'string' && attachment.dataUrl.startsWith('data:')
                ? attachment.dataUrl
                : undefined,
            truncated: attachment.truncated,
        }))
        : undefined,
    presentedFiles: message.presentedFiles && message.presentedFiles.length > 0 ? message.presentedFiles : undefined,
    toolTrace: message.toolTrace && message.toolTrace.length > 0
        ? message.toolTrace.map((trace) => hydratePersistedToolTrace(trace))
        : undefined,
    todos: Array.isArray(message.todos) && message.todos.length > 0 ? message.todos : undefined,
    isStreaming: Boolean(message.isStreaming),
});
