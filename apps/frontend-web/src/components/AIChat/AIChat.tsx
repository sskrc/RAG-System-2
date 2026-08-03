import React, { useState, useRef, useEffect, useCallback } from 'react';
import axios from 'axios';
import { useTranslation } from 'react-i18next';
import { Send, Square, Bot, User, Sparkles, Loader2, FileText, X, ExternalLink, Menu, Code2, ChevronDown, ChevronUp, Info, Paperclip, AlertTriangle, Check, Trash2, Image as ImageIcon, Copy, Pencil } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useConversion } from '../../contexts/ConversionContext';
import { useImageUpscale } from '../../contexts/ImageUpscaleContext';
import { useConfig } from '../../contexts/ConfigContext';
import { getStatusString } from '../../services/ConversionService';
import { getJobStatus as getImageUpscaleJobStatus } from '../../services/ImageUpscaleService';
import GrowiMarkdownPreview from '../Markdown/GrowiMarkdownPreview';
import FullPreviewOverlay from '../FileExplorer/FullPreviewOverlay';
import { Thumbnail } from '../FileExplorer/Components/Thumbnail';
import type { Inode } from '../../types';
import { copyTextToClipboard } from '../../utils/clipboard';
import { clearChatHistory, loadChatHistory, saveChatHistory } from '../../utils/chatHistoryStorage';

interface ChatAttachment {
    id: string;
    kind: 'image' | 'text' | 'document';
    name: string;
    mime: string;
    size: number;
    content?: string;
    dataUrl?: string;
    previewUrl?: string;
    truncated?: boolean;
}

type ChatAttachmentPayload =
    | {
        kind: 'image' | 'document';
        name: string;
        mime: string;
        size: number;
        data: string;
    }
    | {
        kind: 'text';
        name: string;
        mime: string;
        size: number;
        content: string;
        truncated: boolean;
    };

interface PresentedFileItem {
    path: string;
    filename: string;
    uuid?: string;
    kind?: string;
    size?: number;
    note?: string;
    mime?: string;
    is_dir?: boolean;
}

interface Message {
    role: 'user' | 'assistant';
    content: string;
    thinking?: string;
    image?: string; // Base64 data URI of the image
    attachments?: ChatAttachment[];
    presentedFiles?: PresentedFileItem[];
    sources?: SourceItem[];
    toolTrace?: ToolTraceItem[];
    context?: string;
    rawDetails?: Record<string, unknown>;
    isStreaming?: boolean;
    statusStage?: string;
}

type ChatHistoryEntry = {
    role: 'user' | 'assistant' | 'system';
    content: string;
};

interface SourceItem {
    source_key?: string;
    filename: string;
    uuid: string;
    path?: string | null;
    unit_index?: number | null;
    unit_type?: string | null;
    search_role?: string | null;
    display_role_ja?: string | null;
    caption_provider?: string | null;
    caption_model?: string | null;
    caption_device?: string | null;
    ocr_provider?: string | null;
    ocr_device?: string | null;
    score?: number;
    dense_score?: number;
    lexical_score?: number;
    relevance?: number;
    match_reason?: string | null;
    search_variant?: string | null;
    query_kind?: string | null;
}

interface ToolTraceItem {
    type: 'thinking' | 'assistant_text' | 'tool_start' | 'tool_result' | 'tool_error';
    tool: string;
    call_id?: string;
    step?: number;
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
    jobs?: Array<Record<string, any>>;
    uploaded?: Array<Record<string, any>>;
    uploaded_count?: number;
    pending_operation?: Record<string, any>;
    operation_result?: Record<string, any>;
    operation_status?: 'pending' | 'executing' | 'executed' | 'rejected' | 'error';
    operation_error?: string;
    operation_summary?: string;
    images?: SearchImageItem[];
}

interface SearchImageItem {
    title?: string;
    image_url: string;
    thumbnail_url: string;
    page_url?: string;
    engine?: string;
    category?: string;
}

interface ChatInterfaceProps {
    onMenuClick?: () => void;
    onNavigate?: (tab: string) => void;
    selectedFileUuid?: string;
    autoFocus?: boolean;
}

const TEXT_ATTACHMENT_EXTENSIONS = new Set([
    'txt', 'md', 'markdown', 'json', 'jsonl', 'csv', 'tsv', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf',
    'log', 'xml', 'html', 'htm', 'css', 'js', 'jsx', 'ts', 'tsx', 'py', 'rs', 'go', 'java', 'c', 'cc',
    'cpp', 'h', 'hpp', 'cs', 'rb', 'php', 'sh', 'bash', 'zsh', 'fish', 'ps1', 'bat', 'cmd', 'sql',
    'diff', 'patch', 'tex', 'svg'
]);
const IMAGE_ATTACHMENT_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'heic', 'heif']);
const DOCUMENT_ATTACHMENT_EXTENSIONS = new Set(['pdf', 'doc', 'docx', 'ppt', 'pptx', 'xls', 'xlsx', 'odt', 'ods', 'odp', 'rtf']);
const MIME_BY_EXTENSION: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    gif: 'image/gif',
    bmp: 'image/bmp',
    tif: 'image/tiff',
    tiff: 'image/tiff',
    heic: 'image/heic',
    heif: 'image/heif',
    pdf: 'application/pdf',
    doc: 'application/msword',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ppt: 'application/vnd.ms-powerpoint',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    xls: 'application/vnd.ms-excel',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    odt: 'application/vnd.oasis.opendocument.text',
    ods: 'application/vnd.oasis.opendocument.spreadsheet',
    odp: 'application/vnd.oasis.opendocument.presentation',
    rtf: 'application/rtf',
};

const MAX_TEXT_ATTACHMENT_BYTES = 512 * 1024;
const MAX_TOTAL_TEXT_ATTACHMENT_BYTES = 1024 * 1024;
const MAX_BINARY_ATTACHMENT_BYTES = 12 * 1024 * 1024;
const MAX_TOTAL_BINARY_ATTACHMENT_BYTES = 24 * 1024 * 1024;
const MAX_IMAGE_ATTACHMENTS = 4;
// History persistence caps sized for IndexedDB (browser-local, never on the
// wire). A single attachment data URL stays well below this thanks to the
// upload caps above; the whole-history cap sheds oldest messages first.
const MAX_PERSISTED_ATTACHMENT_DATA_URL_CHARS = 20 * 1024 * 1024;
const MAX_PERSISTED_HISTORY_CHARS = 64 * 1024 * 1024;

const formatBytes = (bytes: number) => {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    let value = bytes;
    let index = 0;
    while (value >= 1024 && index < units.length - 1) {
        value /= 1024;
        index += 1;
    }
    return index === 0 ? `${Math.round(value)} ${units[index]}` : `${value.toFixed(1)} ${units[index]}`;
};

const fileExtension = (name: string) => {
    const part = name.split('.').pop();
    return part && part !== name ? part.toLowerCase() : '';
};

const mimeForFile = (file: File, ext = fileExtension(file.name)) => file.type || MIME_BY_EXTENSION[ext] || 'application/octet-stream';

const safeRandomId = () => {
    const cryptoApi = globalThis.crypto;
    if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
        return cryptoApi.randomUUID();
    }
    if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
        const values = new Uint32Array(4);
        cryptoApi.getRandomValues(values);
        return Array.from(values, (value) => value.toString(16).padStart(8, '0')).join('');
    }
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
};

const attachmentIdForFile = (file: File) => `${file.name}-${file.size}-${file.lastModified}-${safeRandomId()}`;

const revokeAttachmentPreviewUrl = (previewUrl?: string) => {
    if (!previewUrl || !previewUrl.startsWith('blob:')) return;
    try {
        URL.revokeObjectURL(previewUrl);
    } catch {
        // Ignore invalid or already-revoked blob URLs.
    }
};

const arrayBufferToBase64 = (buffer: ArrayBuffer) => {
    const bytes = new Uint8Array(buffer);
    const chunkSize = 0x8000;
    let binary = '';
    for (let index = 0; index < bytes.length; index += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
    }
    return btoa(binary);
};

const looksLikeText = (text: string) => {
    if (text.includes('\u0000')) return false;
    const sample = text.slice(0, 4096);
    if (!sample) return true;
    const suspicious = [...sample].filter((ch) => {
        const code = ch.charCodeAt(0);
        return code < 9 || (code > 13 && code < 32);
    }).length;
    return suspicious / sample.length < 0.02;
};

const readAsDataUrlWithFileReader = (file: File) => new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Failed to read file'));
    reader.readAsDataURL(file);
});

const readAsDataUrl = async (file: File, mime: string) => {
    try {
        const value = await readAsDataUrlWithFileReader(file);
        if (value.startsWith('data:')) return value;
    } catch {
        // Fall through to arrayBuffer; some OS-provided screenshot files fail FileReader sporadically.
    }
    const buffer = await file.arrayBuffer();
    return `data:${mime || 'application/octet-stream'};base64,${arrayBufferToBase64(buffer)}`;
};

const restoreAttachmentForEditing = (attachment: ChatAttachment): ChatAttachment | null => {
    const base = {
        id: attachment.id || safeRandomId(),
        kind: attachment.kind,
        name: attachment.name || 'Attachment',
        mime: attachment.mime || 'application/octet-stream',
        size: typeof attachment.size === 'number' ? attachment.size : 0,
        truncated: attachment.truncated,
    };

    if (attachment.kind === 'text') {
        if (typeof attachment.content !== 'string') return null;
        return {
            ...base,
            content: attachment.content,
        };
    }

    if (typeof attachment.dataUrl !== 'string' || !attachment.dataUrl.startsWith('data:')) {
        return null;
    }

    return {
        ...base,
        dataUrl: attachment.dataUrl,
        previewUrl: attachment.kind === 'image'
            ? attachment.previewUrl || attachment.dataUrl
            : attachment.previewUrl,
    };
};

type PersistedChatAttachment = {
    id?: string;
    kind: 'image' | 'text' | 'document';
    name: string;
    mime: string;
    size: number;
    content?: string;
    dataUrl?: string;
    truncated?: boolean;
};

type PersistedPresentedFileItem = PresentedFileItem;

type PersistedHistoryJobItem = {
    job_id?: string;
    id?: string;
    source_path?: string;
    source_label?: string;
    target_format?: string;
    save_to_storage?: boolean;
};

type PersistedOperationPreview = {
    summary?: string;
    warning?: string;
};

type PersistedPendingOperation = {
    kind?: string;
    arguments?: Record<string, unknown>;
    target?: {
        path?: string;
    };
    preview?: PersistedOperationPreview;
};

type PersistedOperationResult = {
    target?: {
        path?: string;
    };
};

type PersistedSearchImageItem = {
    title?: string;
    image_url: string;
    thumbnail_url: string;
    page_url?: string;
    engine?: string;
    category?: string;
};

type PersistedToolTraceItem = {
    type: 'thinking' | 'assistant_text' | 'tool_start' | 'tool_result' | 'tool_error';
    tool: string;
    call_id?: string;
    step?: number;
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

type PersistedChatMessage = {
    role: Message['role'];
    content: string;
    thinking?: string;
    context?: string;
    attachments?: PersistedChatAttachment[];
    presentedFiles?: PersistedPresentedFileItem[];
    toolTrace?: PersistedToolTraceItem[];
    isStreaming?: boolean;
};

type PersistedChatHistory = {
    version: 1;
    messages: PersistedChatMessage[];
};

const truncatePersistedText = (value: unknown, maxLength: number) => {
    if (typeof value !== 'string' || maxLength <= 0) return undefined;
    return value.length > maxLength ? value.slice(0, maxLength) : value;
};

const persistHistoryText = (value: unknown, aggressive: boolean, maxLength: number) => {
    if (typeof value !== 'string') return undefined;
    return aggressive ? truncatePersistedText(value, maxLength) : value;
};

const sanitizeHistoryJob = (job: Record<string, any>, aggressive: boolean): PersistedHistoryJobItem => ({
    job_id: persistHistoryText(job.job_id ?? job.id, aggressive, 128),
    id: persistHistoryText(job.id, aggressive, 128),
    source_path: persistHistoryText(job.source_path ?? job.source, aggressive, 256),
    source_label: persistHistoryText(job.source_label ?? job.source_path, aggressive, 256),
    target_format: persistHistoryText(job.target_format, aggressive, 64),
    save_to_storage: typeof job.save_to_storage === 'boolean' ? job.save_to_storage : undefined,
});

const sanitizeHistoryPendingArguments = (operation: Record<string, any>, aggressive: boolean): Record<string, unknown> | undefined => {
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

const sanitizeHistoryOperation = (operation: Record<string, any> | undefined, aggressive: boolean): PersistedPendingOperation | undefined => {
    if (!operation || typeof operation !== 'object') return undefined;
    const target = operation.target && typeof operation.target === 'object' ? operation.target as Record<string, any> : undefined;
    const preview = operation.preview && typeof operation.preview === 'object' ? operation.preview as Record<string, any> : undefined;
    const targetPath = persistHistoryText(target?.path, aggressive, 512);
    const summary = persistHistoryText(preview?.summary, aggressive, 512);
    const warning = persistHistoryText(preview?.warning, aggressive, 512);
    const argumentsValue = sanitizeHistoryPendingArguments(operation, aggressive);
    return {
        kind: persistHistoryText(operation.kind, aggressive, 64),
        ...(argumentsValue ? { arguments: argumentsValue } : {}),
        ...(targetPath ? { target: { path: targetPath } } : {}),
        ...((summary || warning) ? { preview: { summary, warning } } : {}),
    };
};

const sanitizeHistoryOperationResult = (operationResult: Record<string, any> | undefined, aggressive: boolean): PersistedOperationResult | undefined => {
    if (!operationResult || typeof operationResult !== 'object') return undefined;
    const target = operationResult.target && typeof operationResult.target === 'object' ? operationResult.target as Record<string, any> : undefined;
    const targetPath = persistHistoryText(target?.path, aggressive, 512);
    return targetPath ? { target: { path: targetPath } } : undefined;
};

const sanitizeHistoryToolTrace = (trace: ToolTraceItem, aggressive: boolean): PersistedToolTraceItem => ({
    type: trace.type,
    tool: persistHistoryText(trace.tool, aggressive, 128) || 'tool',
    call_id: persistHistoryText(trace.call_id, aggressive, 128),
    step: typeof trace.step === 'number' ? trace.step : undefined,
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

const sanitizeHistoryAttachment = (attachment: ChatAttachment, aggressive: boolean): PersistedChatAttachment => {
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

const sanitizeHistoryMessage = (message: Message, aggressive: boolean): PersistedChatMessage => ({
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
    isStreaming: message.isStreaming ? true : undefined,
});

const buildPersistedChatHistory = (messages: Message[], aggressive: boolean): PersistedChatHistory => ({
    version: 1,
    messages: messages.map((message) => sanitizeHistoryMessage(message, aggressive)),
});

const hydratePersistedToolTrace = (trace: PersistedToolTraceItem): ToolTraceItem => ({
    ...trace,
    operation_status: trace.operation_status || (trace.pending_operation ? 'pending' : trace.operation_result ? 'executed' : undefined),
});

const hydratePersistedMessage = (message: PersistedChatMessage): Message => ({
    role: message.role,
    content: message.content || '',
    thinking: message.thinking,
    context: message.context,
    attachments: message.attachments && message.attachments.length > 0
        ? message.attachments.map((attachment) => ({
            id: attachment.id || safeRandomId(),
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
    isStreaming: Boolean(message.isStreaming),
});

const mergeSources = (existing: SourceItem[] = [], incoming: SourceItem[] = []) => {
    const merged: SourceItem[] = [];
    const seen = new Set<string>();
    [...existing, ...incoming].forEach((source) => {
        const key = source.source_key || `${source.uuid}:${source.unit_index ?? 'x'}:${source.unit_type ?? 'x'}`;
        if (seen.has(key)) return;
        seen.add(key);
        merged.push(source);
    });
    return merged;
};

const mergePresentedFiles = (existing: PresentedFileItem[] = [], incoming: PresentedFileItem[] = []) => {
    const merged: PresentedFileItem[] = [];
    const seen = new Set<string>();
    [...existing, ...incoming].forEach((file) => {
        const path = String(file?.path || '').trim();
        const uuid = String(file?.uuid || '').trim();
        if (!path && !uuid) return;
        const key = path || uuid;
        if (seen.has(key)) return;
        seen.add(key);
        merged.push({
            ...file,
            path,
            uuid: uuid || undefined,
            filename: file.filename || path.split('/').filter(Boolean).pop() || path || 'File',
        });
    });
    return merged;
};

// Minimal Inode for the Thumbnail component; real metadata is resolved when the preview opens.
const presentedFileToInode = (file: PresentedFileItem): Inode => ({
    id: 0,
    parent_id: 0,
    name: file.filename || file.path || 'File',
    kind: file.is_dir ? 'Directory' : 'File',
    size: file.size ?? 0,
    mtime: '',
    file_uuid: file.uuid?.trim() || null,
    content_hash: null,
    acl: { entries: {}, inherit: false, inherit_owner: false },
    owner_uid: 0,
    owner_gid: 0,
    mode: 0,
});

const resolvePresentedFileInode = async (token: string): Promise<Inode | undefined> => {
    try {
        const resp = await axios.get(`/api/fs/metadata/uuid/${encodeURIComponent(token)}`);
        return resp.data as Inode;
    } catch {
        if (!/^\d+$/.test(token)) return undefined;
        try {
            const resp = await axios.get(`/api/fs/metadata/${token}`);
            return resp.data as Inode;
        } catch {
            return undefined;
        }
    }
};

const messageHasTimelineThinking = (message: Message) => (
    (message.toolTrace || []).some((trace) => trace.type === 'thinking' && Boolean((trace.content || '').trim()))
);

const messageHasTimelineActivity = (message: Message) => (
    Boolean(message.content.trim())
    || Boolean((message.thinking || '').trim())
    || Boolean(message.toolTrace && message.toolTrace.length > 0)
);

const ChatInterface: React.FC<ChatInterfaceProps> = ({ onMenuClick, onNavigate, selectedFileUuid, autoFocus }) => {
    const { t } = useTranslation();
    const { registerJob, jobs: conversionJobs } = useConversion();
    const { config: shellConfig } = useConfig();
    const { jobs: imageUpscaleJobs, registerJob: registerImageUpscaleJob } = useImageUpscale();
    const [messages, setMessages] = useState<Message[]>([]);
    const [input, setInput] = useState('');
    const [loading, setLoading] = useState(false);
    const [previewTarget, setPreviewTarget] = useState<{ uuid: string; filename: string; inode?: Inode } | null>(null);
    const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
    const [attachmentNotice, setAttachmentNotice] = useState<string | null>(null);
    const [dragActive, setDragActive] = useState(false);
    const [guideOpen, setGuideOpen] = useState(false);
    const [aiStatus, setAiStatus] = useState<any>(null);
    const [expandedDetails, setExpandedDetails] = useState<Set<number>>(new Set());
    const [expandedThinking, setExpandedThinking] = useState<Set<number>>(new Set());
    const [expandedTraceThinking, setExpandedTraceThinking] = useState<Set<string>>(new Set());
    const scrollRef = useRef<HTMLDivElement>(null);
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    // Any edit in the chat box puts the GPU queues on standby so the answer
    // starts immediately; the claim expires by itself after ~15s of silence.
    const lastTypingPingRef = useRef(0);
    const notifyChatActivity = () => {
        const now = Date.now();
        if (now - lastTypingPingRef.current < 4000) return;
        lastTypingPingRef.current = now;
        void fetch('/api/fs/ai/chat/activity', { method: 'POST' }).catch(() => {});
    };
    const fileInputRef = useRef<HTMLInputElement>(null);
    const noticeTimerRef = useRef<number | null>(null);
    const registeredAiJobIdsRef = useRef<Set<string>>(new Set());
    const attachmentsRef = useRef<ChatAttachment[]>([]);
    const abortControllerRef = useRef<AbortController | null>(null);
    const messagesRef = useRef<Message[]>([]);
    const historyHydratedRef = useRef(false);
    const historySaveTimerRef = useRef<number | null>(null);
    const lastPersistedHistoryPayloadRef = useRef<string | null>(null);
    const historySaveRequestSeqRef = useRef(0);
    const historyRestoreRequestSeqRef = useRef(0);
    const editAbortPendingRef = useRef(false);
    const previewRequestSeqRef = useRef(0);
    const previewHistoryActiveRef = useRef(false);
    const stoppedTextRef = useRef(t('chat.stopped'));
    const stickToBottomRef = useRef(true);

    const focusComposer = useCallback(() => {
        const textarea = textareaRef.current;
        if (!textarea) return;
        try {
            textarea.focus({ preventScroll: true });
        } catch {
            textarea.focus();
        }
    }, []);

    const isMobile = useIsMobile();
    const chatMessagePadding = isMobile ? '12px' : '24px';
    const chatMessageGap = isMobile ? '10px' : '16px';
    const chatMessageAvatarSize = isMobile ? '28px' : '32px';
    const chatMessageBubblePadding = isMobile ? '10px 10px' : '12px 16px';
    const searchImageGridColumns = isMobile
        ? 'repeat(auto-fit, minmax(56px, 1fr))'
        : 'repeat(auto-fit, minmax(160px, 1fr))';

    useEffect(() => {
        stoppedTextRef.current = t('chat.stopped');
    }, [t]);

    const isScrolledNearBottom = useCallback((element: HTMLDivElement) => {
        return element.scrollHeight - element.scrollTop - element.clientHeight < 96;
    }, []);

    const handleMessagesScroll = useCallback(() => {
        const element = scrollRef.current;
        if (!element) return;
        stickToBottomRef.current = isScrolledNearBottom(element);
    }, [isScrolledNearBottom]);

    const saveHistorySnapshot = useCallback(async (messagesToPersist: Message[]) => {
        const requestId = historySaveRequestSeqRef.current + 1;
        historySaveRequestSeqRef.current = requestId;
        const isCurrentRequest = () => historySaveRequestSeqRef.current === requestId;

        if (messagesToPersist.length === 0) {
            if (!isCurrentRequest()) return false;
            await clearChatHistory();
            lastPersistedHistoryPayloadRef.current = null;
            return true;
        }

        // Shed oldest messages when the serialized history exceeds the
        // IndexedDB budget; as a last resort keep attachment metadata only.
        let working = messagesToPersist;
        let payload = JSON.stringify(buildPersistedChatHistory(working, false));
        while (payload.length > MAX_PERSISTED_HISTORY_CHARS && working.length > 1) {
            if (!isCurrentRequest()) return false;
            working = working.slice(1);
            payload = JSON.stringify(buildPersistedChatHistory(working, false));
        }
        if (payload.length > MAX_PERSISTED_HISTORY_CHARS) {
            payload = JSON.stringify(buildPersistedChatHistory(working, true));
            if (payload.length > MAX_PERSISTED_HISTORY_CHARS) return false;
        }

        if (!isCurrentRequest()) return false;
        if (payload === lastPersistedHistoryPayloadRef.current) return true;
        if (!(await saveChatHistory(payload))) return false;
        if (!isCurrentRequest()) return false;
        lastPersistedHistoryPayloadRef.current = payload;
        return true;
    }, []);

    useEffect(() => {
        if (!stickToBottomRef.current) return;
        const frame = window.requestAnimationFrame(() => {
            const element = scrollRef.current;
            if (!element) return;
            element.scrollTop = element.scrollHeight;
        });
        return () => window.cancelAnimationFrame(frame);
    }, [messages]);

    useEffect(() => {
        if (!autoFocus) return;
        const timer = window.setTimeout(() => {
            focusComposer();
        }, 0);
        return () => window.clearTimeout(timer);
    }, [autoFocus, focusComposer]);

    useEffect(() => {
        attachmentsRef.current = attachments;
    }, [attachments]);

    useEffect(() => {
        messagesRef.current = messages;
    }, [messages]);

    const registerImageUpscaleJobs = useCallback((messagesToScan: Message[]) => {
        messagesToScan.forEach((message) => {
            if (message.role !== 'assistant' || !message.toolTrace) return;
            message.toolTrace.forEach((trace) => {
                if (trace.type !== 'tool_result' || trace.tool !== 'image_upscale' || !trace.job_id) return;
                const imageUpscaleJobId = String(trace.job_id || '').trim();
                if (!imageUpscaleJobId || registeredAiJobIdsRef.current.has(imageUpscaleJobId)) return;
                registeredAiJobIdsRef.current.add(imageUpscaleJobId);
                // 復元したジョブを盲目的に Pending で登録すると、完了済みジョブの
                // 自動ダウンロードがリロードのたびに再実行されたり、サーバーから
                // 消えたジョブを永久にポーリングし続けたりするため、サーバーの
                // 現在状態を確認してから登録する。404 (期限切れ・再起動) なら追跡しない。
                void getImageUpscaleJobStatus(imageUpscaleJobId)
                    .then((current) => {
                        registerImageUpscaleJob({
                            source_uuid: trace.source_uuid,
                            source_label: trace.source_label,
                            download_url: trace.download_url,
                            status_url: trace.status_url,
                            ...current,
                            id: imageUpscaleJobId,
                            downloaded: getStatusString(current.status) === 'Completed',
                        });
                    })
                    .catch(() => {
                        // ジョブがもう存在しない — トレース側は完了表示にフォールバックする
                    });
            });
        });
    }, [registerImageUpscaleJob]);

    useEffect(() => {
        const requestId = historyRestoreRequestSeqRef.current + 1;
        historyRestoreRequestSeqRef.current = requestId;
        const isCurrentRequest = () => historyRestoreRequestSeqRef.current === requestId;
        let cancelled = false;
        const restoreHistory = async () => {
            try {
                const raw = await loadChatHistory();
                if (cancelled || !isCurrentRequest()) return;
                if (!raw) {
                    historyHydratedRef.current = true;
                    lastPersistedHistoryPayloadRef.current = null;
                    return;
                }

                const parsed = JSON.parse(raw) as Partial<PersistedChatHistory>;
                if (parsed.version !== 1 || !Array.isArray(parsed.messages)) {
                    throw new Error('Invalid chat history payload');
                }

                const restoredMessages = parsed.messages
                    .filter((item): item is PersistedChatMessage => Boolean(item) && typeof item === 'object' && 'role' in item && 'content' in item)
                    .map((item) => hydratePersistedMessage(item))
                    .map((message) => ({
                        ...message,
                        presentedFiles: message.presentedFiles ? mergePresentedFiles([], message.presentedFiles) : undefined,
                        isStreaming: false,
                        content: message.role === 'assistant' && message.isStreaming && !messageHasTimelineActivity(message)
                            ? stoppedTextRef.current
                            : message.content,
                    }));

                historyHydratedRef.current = true;
                lastPersistedHistoryPayloadRef.current = raw;
                registerImageUpscaleJobs(restoredMessages);
                if (restoredMessages.length > 0) {
                    setMessages(restoredMessages);
                } else {
                    void clearChatHistory();
                    lastPersistedHistoryPayloadRef.current = null;
                }
            } catch (error) {
                if (!isCurrentRequest()) return;
                console.warn('Failed to restore chat history from IndexedDB:', error);
                void clearChatHistory();
                historyHydratedRef.current = true;
                lastPersistedHistoryPayloadRef.current = null;
            }
        };

        void restoreHistory();
        return () => {
            cancelled = true;
        };
    }, [registerImageUpscaleJobs]);

    useEffect(() => {
        if (!historyHydratedRef.current) return;
        if (historySaveTimerRef.current) window.clearTimeout(historySaveTimerRef.current);
        historySaveTimerRef.current = window.setTimeout(() => {
            historySaveTimerRef.current = null;
            void saveHistorySnapshot(messagesRef.current);
        }, 120);

        return () => {
            if (historySaveTimerRef.current) {
                window.clearTimeout(historySaveTimerRef.current);
                historySaveTimerRef.current = null;
            }
        };
    }, [messages, saveHistorySnapshot]);

    useEffect(() => {
        const flushHistory = () => {
            if (!historyHydratedRef.current) return;
            void saveHistorySnapshot(messagesRef.current);
        };

        window.addEventListener('pagehide', flushHistory);
        window.addEventListener('beforeunload', flushHistory);

        return () => {
            window.removeEventListener('pagehide', flushHistory);
            window.removeEventListener('beforeunload', flushHistory);
            if (historySaveTimerRef.current) {
                window.clearTimeout(historySaveTimerRef.current);
                historySaveTimerRef.current = null;
            }
            if (historyHydratedRef.current) {
                void saveHistorySnapshot(messagesRef.current);
            }
        };
    }, [saveHistorySnapshot]);

    useEffect(() => {
        return () => {
            abortControllerRef.current?.abort();
            attachmentsRef.current.forEach((attachment) => {
                if (attachment.previewUrl) URL.revokeObjectURL(attachment.previewUrl);
            });
            if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
            if (historyHydratedRef.current) {
                void saveHistorySnapshot(messagesRef.current);
            }
        };
    }, [saveHistorySnapshot]);

    const showAttachmentNotice = useCallback((message: string) => {
        setAttachmentNotice(message);
        if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = window.setTimeout(() => setAttachmentNotice(null), 4200);
    }, []);

    const registerFfmpegJobs = useCallback((jobs: Array<Record<string, any>> = []) => {
        jobs.forEach((job) => {
            const jobId = String(job.job_id || job.id || '').trim();
            if (!jobId || registeredAiJobIdsRef.current.has(jobId)) return;
            registeredAiJobIdsRef.current.add(jobId);
            const sourcePath = String(job.source_path || job.source || '').trim();
            const sourceLabel = String(job.source_path || job.source_label || '').trim();
            registerJob({
                id: jobId,
                source: sourcePath,
                target: String(job.target_format || ''),
                status: 'Pending',
                progress: 0,
                output_uuid: null,
                output_filename: sourceLabel ? `${sourceLabel} -> ${String(job.target_format || '').toUpperCase()}` : null,
                parent_ino: null,
                save_to_storage: job.save_to_storage ?? true,
            });
        });
    }, [registerJob]);

    const registerAiImageUpscaleJobs = useCallback((jobs: Array<Record<string, any>> = []) => {
        jobs.forEach((job) => {
            const jobId = String(job.job_id || job.id || '').trim();
            if (!jobId || registeredAiJobIdsRef.current.has(jobId)) return;
            registeredAiJobIdsRef.current.add(jobId);
            registerImageUpscaleJob({
                id: jobId,
                source: String(job.source || job.source_uuid || job.source_label || ''),
                source_uuid: job.source_uuid || undefined,
                source_label: job.source_label || undefined,
                target: String(job.output_filename || job.source_label || ''),
                status: 'Pending',
                progress: 0,
                created_at: Date.now() / 1000,
                model_id: String(job.model_id || ''),
                scale: typeof job.scale === 'number' ? job.scale : 0,
                output_uuid: null,
                output_filename: job.output_filename || null,
                parent_ino: null,
                save_to_storage: typeof job.save_to_storage === 'boolean' ? job.save_to_storage : true,
                downloaded: false,
                download_url: job.download_url,
                status_url: job.status_url,
                events_url: job.events_url,
                stage: 'queued',
                stage_detail: 'waiting for worker',
            });
        });
    }, [registerImageUpscaleJob]);

    const updateLastAssistantMessage = (updater: (message: Message) => Message) => {
        setMessages((prev) => {
            if (prev.length === 0) return prev;
            const updated = [...prev];
            const lastIndex = updated.length - 1;
            if (updated[lastIndex].role !== 'assistant') return prev;
            updated[lastIndex] = updater(updated[lastIndex]);
            return updated;
        });
    };

    const appendToolTrace = (trace: ToolTraceItem) => {
        updateLastAssistantMessage((message) => ({
            ...message,
            toolTrace: [...(message.toolTrace || []), trace],
        }));
    };

    const appendThinkingTraceChunk = (chunk: string, step?: number) => {
        updateLastAssistantMessage((message) => {
            const toolTrace = [...(message.toolTrace || [])];
            const lastIndex = toolTrace.length - 1;
            const lastTrace = lastIndex >= 0 ? toolTrace[lastIndex] : undefined;
            if (lastTrace?.type === 'thinking' && lastTrace.step === step) {
                toolTrace[lastIndex] = {
                    ...lastTrace,
                    content: `${lastTrace.content || ''}${chunk}`,
                };
            } else {
                toolTrace.push({
                    type: 'thinking',
                    tool: 'thinking',
                    label: t('chat.thinking'),
                    step,
                    content: chunk,
                });
            }
            return {
                ...message,
                toolTrace,
                rawDetails: {
                    ...(message.rawDetails || {}),
                    thinking: `${String((message.rawDetails as Record<string, unknown> | undefined)?.thinking || '')}${chunk}`,
                },
            };
        });
    };

    const applyStreamPayload = (parsed: any, fullContentRef: { current: string }) => {
        if (!parsed || typeof parsed !== 'object') return;

        if (parsed.type === 'status') {
            const stage = typeof parsed.stage === 'string' ? parsed.stage : '';
            updateLastAssistantMessage((message) => ({ ...message, statusStage: stage }));
            return;
        }

        if (parsed.type === 'metadata') {
            const stateJobs = parsed.raw_outputs?.workflow_state?.ffmpeg_jobs;
            if (Array.isArray(stateJobs)) registerFfmpegJobs(stateJobs);
            const incomingPresentedFiles = Array.isArray(parsed.presented_files) ? parsed.presented_files : [];
            updateLastAssistantMessage((message) => ({
                ...message,
                sources: mergeSources(message.sources, parsed.sources || []),
                presentedFiles: mergePresentedFiles(message.presentedFiles, incomingPresentedFiles),
                context: typeof parsed.context === 'string' ? parsed.context : message.context,
                rawDetails: {
                    ...(message.rawDetails || {}),
                    raw_outputs: parsed.raw_outputs ?? (message.rawDetails as Record<string, unknown> | undefined)?.raw_outputs,
                    tool_plan: parsed.tool_plan ?? (message.rawDetails as Record<string, unknown> | undefined)?.tool_plan,
                    query_profile: parsed.query_profile ?? (message.rawDetails as Record<string, unknown> | undefined)?.query_profile,
                    tool_trace: parsed.tool_trace ?? (message.rawDetails as Record<string, unknown> | undefined)?.tool_trace,
                    context: typeof parsed.context === 'string' ? parsed.context : message.context,
                    sources: parsed.sources || message.sources || [],
                    presented_files: incomingPresentedFiles.length > 0 ? incomingPresentedFiles : message.presentedFiles || [],
                    mode: parsed.mode ?? (message.rawDetails as Record<string, unknown> | undefined)?.mode,
                },
            }));
            return;
        }

        if (parsed.type === 'assistant_text') {
            const content = String(parsed.content || '');
            if (!content.trim()) return;
            appendToolTrace({
                type: 'assistant_text',
                tool: 'assistant',
                step: typeof parsed.step === 'number' ? parsed.step : undefined,
                label: t('chat.assistantLabel', { defaultValue: 'Assistant' }),
                content,
            });
            return;
        }

        if (parsed.type === 'tool_start' || parsed.type === 'tool_result' || parsed.type === 'tool_error') {
            appendToolTrace({
                type: parsed.type,
                tool: String(parsed.tool || 'tool'),
                call_id: parsed.call_id,
                step: typeof parsed.step === 'number' ? parsed.step : undefined,
                label: parsed.label,
                detail: parsed.detail,
                content: parsed.content,
                summary: parsed.summary,
                error: parsed.error,
                duration_ms: typeof parsed.duration_ms === 'number' ? parsed.duration_ms : undefined,
                source_count: typeof parsed.source_count === 'number' ? parsed.source_count : undefined,
                file_count: typeof parsed.file_count === 'number' ? parsed.file_count : undefined,
                unit_count: typeof parsed.unit_count === 'number' ? parsed.unit_count : undefined,
                mode: parsed.mode,
                job_id: parsed.job_id,
                source_uuid: parsed.source_uuid,
                source_path: parsed.source_path,
                source_label: parsed.source_label,
                model_id: parsed.model_id,
                scale: typeof parsed.scale === 'number' ? parsed.scale : undefined,
                output_filename: parsed.output_filename,
                target_format: parsed.target_format,
                save_to_storage: typeof parsed.save_to_storage === 'boolean' ? parsed.save_to_storage : undefined,
                status_url: parsed.status_url,
                download_url: parsed.download_url,
                download_ready: typeof parsed.download_ready === 'boolean' ? parsed.download_ready : undefined,
                jobs: Array.isArray(parsed.jobs) ? parsed.jobs : undefined,
                uploaded: Array.isArray(parsed.uploaded) ? parsed.uploaded : undefined,
                uploaded_count: typeof parsed.uploaded_count === 'number' ? parsed.uploaded_count : undefined,
                pending_operation: parsed.pending_operation && typeof parsed.pending_operation === 'object' ? parsed.pending_operation : undefined,
                operation_result: parsed.operation_result && typeof parsed.operation_result === 'object' ? parsed.operation_result : undefined,
                operation_status: parsed.pending_operation ? 'pending' : (parsed.operation_result ? 'executed' : undefined),
                images: Array.isArray(parsed.images)
                    ? parsed.images
                        .map((image: any): SearchImageItem | null => {
                            if (!image || typeof image !== 'object') return null;
                            const typed = image as Record<string, any>;
                            const imageUrl = typeof typed.image_url === 'string'
                                ? typed.image_url
                                : typeof typed.img_src === 'string'
                                    ? typed.img_src
                                    : '';
                            const thumbnailUrl = typeof typed.thumbnail_url === 'string'
                                ? typed.thumbnail_url
                                : typeof typed.thumbnail === 'string'
                                    ? typed.thumbnail
                                    : imageUrl;
                            if (!imageUrl && !thumbnailUrl) return null;
                            return {
                                title: typeof typed.title === 'string'
                                    ? typed.title
                                    : typeof typed.label === 'string'
                                        ? typed.label
                                        : undefined,
                                image_url: imageUrl || thumbnailUrl,
                                thumbnail_url: thumbnailUrl || imageUrl,
                                page_url: typeof typed.page_url === 'string'
                                    ? typed.page_url
                                    : typeof typed.url === 'string'
                                        ? typed.url
                                        : undefined,
                                engine: typeof typed.engine === 'string' ? typed.engine : undefined,
                                category: typeof typed.category === 'string' ? typed.category : undefined,
                            } as SearchImageItem;
                        })
                        .filter((image: SearchImageItem | null): image is SearchImageItem => Boolean(image))
                    : undefined,
            });
            if (parsed.type === 'tool_result' && parsed.tool === 'ffmpeg_convert' && Array.isArray(parsed.jobs)) {
                registerFfmpegJobs(parsed.jobs);
            }
            if (parsed.type === 'tool_result' && parsed.tool === 'image_upscale' && parsed.job_id) {
                const imageUpscaleJobId = String(parsed.job_id || '').trim();
                if (imageUpscaleJobId && !registeredAiJobIdsRef.current.has(imageUpscaleJobId)) {
                    registeredAiJobIdsRef.current.add(imageUpscaleJobId);
                    registerImageUpscaleJob({
                        id: imageUpscaleJobId,
                        source: String(parsed.source_path || parsed.source_uuid || parsed.source_label || ''),
                        source_uuid: parsed.source_uuid || undefined,
                        source_label: parsed.source_label || undefined,
                        target: String(parsed.output_filename || parsed.source_label || ''),
                        status: 'Pending',
                        progress: 0,
                        created_at: Date.now() / 1000,
                        model_id: String(parsed.model_id || ''),
                        scale: typeof parsed.scale === 'number' ? parsed.scale : 0,
                        output_uuid: null,
                        output_filename: parsed.output_filename || null,
                        parent_ino: null,
                        save_to_storage: typeof parsed.save_to_storage === 'boolean' ? parsed.save_to_storage : true,
                        downloaded: false,
                        download_url: parsed.download_url,
                        status_url: parsed.status_url,
                        events_url: undefined,
                        stage: 'queued',
                        stage_detail: 'waiting for worker',
                    });
                }
            }
            if (Array.isArray(parsed.presented_files) && parsed.presented_files.length > 0) {
                updateLastAssistantMessage((message) => ({
                    ...message,
                    presentedFiles: mergePresentedFiles(message.presentedFiles, parsed.presented_files),
                }));
            }
            if (Array.isArray(parsed.sources) && parsed.sources.length > 0) {
                updateLastAssistantMessage((message) => ({
                    ...message,
                    sources: mergeSources(message.sources, parsed.sources || []),
                }));
            }
            return;
        }

        if (parsed.type === 'thinking') {
            const chunk = String(parsed.content || '');
            if (!chunk) return;
            appendThinkingTraceChunk(chunk, typeof parsed.step === 'number' ? parsed.step : undefined);
            return;
        }

        if (parsed.type === 'token') {
            fullContentRef.current += String(parsed.content || '');
            updateLastAssistantMessage((message) => ({
                ...message,
                content: fullContentRef.current,
            }));
        }
    };

    useEffect(() => {
        let mounted = true;
        const fetchAiStatus = async () => {
            try {
                const resp = await axios.get('/api/fs/ai/status', { timeout: 2000 });
                if (mounted) setAiStatus(resp.data);
            } catch {
                if (mounted) setAiStatus(null);
            }
        };

        fetchAiStatus();
        const timer = window.setInterval(fetchAiStatus, 30000);
        return () => {
            mounted = false;
            window.clearInterval(timer);
        };
    }, []);

    const updateToolTraceAt = (messageIndex: number, traceIndex: number, updater: (trace: ToolTraceItem) => ToolTraceItem) => {
        setMessages((prev) => prev.map((message, index) => {
            if (index !== messageIndex || !message.toolTrace) return message;
            return {
                ...message,
                toolTrace: message.toolTrace.map((trace, itemIndex) => (
                    itemIndex === traceIndex ? updater(trace) : trace
                )),
            };
        }));
    };

    const truncateInlineText = (value: unknown, maxLength: number) => {
        const text = typeof value === 'string' ? value.trim() : '';
        if (!text) return '';
        return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
    };

    const buildOperationResumeRequestText = () => '続けてください。';

    const buildOperationFollowUpText = (
        operation: Record<string, any>,
        outcome: 'approved' | 'rejected' | 'error',
        detail = '',
    ) => {
        const preview = operation?.preview && typeof operation.preview === 'object'
            ? operation.preview as Record<string, any>
            : {};
        const target = operation?.target && typeof operation.target === 'object'
            ? operation.target as Record<string, any>
            : {};
        const lines = [
            outcome === 'approved'
                ? '直前の確認待ち操作は承認され、実行されました。'
                : outcome === 'rejected'
                    ? '直前の確認待ち操作は拒否されました。'
                    : '直前の確認待ち操作の実行に失敗しました。',
            `操作種別: ${truncateInlineText(operation?.kind, 64) || 'operation'}`,
        ];
        const summary = truncateInlineText(preview.summary, 400);
        const warning = truncateInlineText(preview.warning, 300);
        const targetPath = truncateInlineText(target.path, 256);
        if (summary) {
            lines.push(`概要: ${summary}`);
        }
        if (targetPath) {
            lines.push(`対象: ${targetPath}`);
        }
        if (warning && outcome !== 'approved') {
            lines.push(`注意: ${warning}`);
        }
        if (detail) {
            lines.push(`結果: ${truncateInlineText(detail, 700)}`);
        }
        lines.push(
            outcome === 'approved'
                ? '前の依頼をそのまま続けてください。承認や内部処理には触れず、結果だけ自然につなげてください。'
                : outcome === 'rejected'
                    ? '前の依頼の続きを、別の方法があれば提案しながら進めてください。拒否や内部処理には触れないでください。'
                    : '前の依頼を中断せず、原因や代替案を簡潔に案内してください。内部処理には触れないでください。',
        );
        return lines.join('\n');
    };

    const rejectPendingOperation = (messageIndex: number, traceIndex: number, operation?: Record<string, any>) => {
        updateToolTraceAt(messageIndex, traceIndex, (trace) => ({
            ...trace,
            operation_status: 'rejected',
        }));
        if (operation) {
            const followUpText = buildOperationFollowUpText(operation, 'rejected');
            void handleSend({
                attachments: [],
                requestText: buildOperationResumeRequestText(),
                clearComposer: false,
                suppressUserBubble: true,
                internalHistoryEntries: [{ role: 'system', content: followUpText }],
            });
        }
    };

    const executePendingOperation = async (messageIndex: number, traceIndex: number, operation: Record<string, any>) => {
        updateToolTraceAt(messageIndex, traceIndex, (trace) => ({
            ...trace,
            operation_status: 'executing',
            operation_error: undefined,
        }));

        try {
            const response = await axios.post('/api/fs/ai/operations/execute', { operation });
            const result = response.data || {};
            const meta = result.meta && typeof result.meta === 'object' ? result.meta : {};
            const operationResult = meta.operation_result || result.operation_result || result;
            const resultJobs = Array.isArray(result.jobs)
                ? result.jobs
                : Array.isArray(operationResult.jobs)
                    ? operationResult.jobs
                    : [];
            const resultUploaded = Array.isArray(result.uploaded)
                ? result.uploaded
                : Array.isArray(operationResult.uploaded)
                    ? operationResult.uploaded
                    : [];
            const uploadedCount = typeof result.uploaded_count === 'number'
                ? result.uploaded_count
                : typeof operationResult.uploaded_count === 'number'
                    ? operationResult.uploaded_count
                    : (resultUploaded.length > 0 ? resultUploaded.length : undefined);
            if (resultJobs.length > 0) {
                registerFfmpegJobs(resultJobs);
            }
            const resultImageUpscaleJobs = Array.isArray(result.image_upscale_jobs)
                ? result.image_upscale_jobs
                : Array.isArray(operationResult.image_upscale_jobs)
                    ? operationResult.image_upscale_jobs
                    : [];
            if (resultImageUpscaleJobs.length > 0) {
                registerAiImageUpscaleJobs(resultImageUpscaleJobs);
            }
            const firstImageUpscaleJob = resultImageUpscaleJobs[0] as Record<string, any> | undefined;
            updateToolTraceAt(messageIndex, traceIndex, (trace) => ({
                ...trace,
                ...(firstImageUpscaleJob ? {
                    job_id: String(firstImageUpscaleJob.job_id || firstImageUpscaleJob.id || '') || trace.job_id,
                    model_id: firstImageUpscaleJob.model_id || trace.model_id,
                    scale: typeof firstImageUpscaleJob.scale === 'number' ? firstImageUpscaleJob.scale : trace.scale,
                    output_filename: firstImageUpscaleJob.output_filename || trace.output_filename,
                    save_to_storage: typeof firstImageUpscaleJob.save_to_storage === 'boolean'
                        ? firstImageUpscaleJob.save_to_storage
                        : trace.save_to_storage,
                    status_url: firstImageUpscaleJob.status_url || trace.status_url,
                    download_url: firstImageUpscaleJob.download_url || trace.download_url,
                } : {}),
                operation_status: 'executed',
                operation_result: operationResult,
                operation_summary: typeof result.context === 'string' ? result.context : undefined,
                pending_operation: undefined,
                jobs: resultJobs.length > 0 ? resultJobs : trace.jobs,
                uploaded: resultUploaded.length > 0 ? resultUploaded : trace.uploaded,
                uploaded_count: uploadedCount,
            }));
            if (resultUploaded.length > 0) {
                const uploadedPresentedFiles = resultUploaded.map((item: unknown) => {
                    const typed = item as Record<string, any>;
                    const path = String(typed.path || typed.virtual_path || '').trim();
                    return {
                        path,
                        filename: String(
                            typed.filename
                            || typed.name
                            || path.split('/').filter(Boolean).pop()
                            || path
                            || 'File',
                        ),
                        uuid: String(typed.uuid || typed.file_uuid || '').trim() || undefined,
                        kind: typeof typed.kind === 'string' ? typed.kind : undefined,
                        size: typeof typed.size === 'number' ? typed.size : undefined,
                        is_dir: typeof typed.is_dir === 'boolean' ? typed.is_dir : undefined,
                    } as PresentedFileItem;
                }).filter((item: PresentedFileItem): item is PresentedFileItem => Boolean(item.path));
                if (uploadedPresentedFiles.length > 0) {
                    setMessages((prev) => prev.map((message, index) => (
                        index === messageIndex
                            ? { ...message, presentedFiles: mergePresentedFiles(message.presentedFiles, uploadedPresentedFiles) }
                            : message
                    )));
                }
            }
            if (Array.isArray(result.sources) && result.sources.length > 0) {
                setMessages((prev) => prev.map((message, index) => (
                    index === messageIndex
                        ? { ...message, sources: mergeSources(message.sources, result.sources) }
                        : message
                )));
            }
            const followUpText = buildOperationFollowUpText(
                operation,
                'approved',
                typeof result.context === 'string' ? result.context : '',
            );
            void handleSend({
                attachments: [],
                requestText: buildOperationResumeRequestText(),
                clearComposer: false,
                suppressUserBubble: true,
                internalHistoryEntries: [{ role: 'system', content: followUpText }],
            });
        } catch (err) {
            const detail = axios.isAxiosError(err)
                ? (err.response?.data?.detail || err.response?.data || err.message)
                : err instanceof Error
                    ? err.message
                    : String(err);
            updateToolTraceAt(messageIndex, traceIndex, (trace) => ({
                ...trace,
                operation_status: 'error',
                operation_error: typeof detail === 'string' ? detail : JSON.stringify(detail),
            }));
            const followUpText = buildOperationFollowUpText(
                operation,
                'error',
                typeof detail === 'string' ? detail : JSON.stringify(detail),
            );
            void handleSend({
                attachments: [],
                requestText: buildOperationResumeRequestText(),
                clearComposer: false,
                suppressUserBubble: true,
                internalHistoryEntries: [{ role: 'system', content: followUpText }],
            });
        }
    };

    // Auto-expand textarea height
    useEffect(() => {
        const textarea = textareaRef.current;
        if (textarea) {
            textarea.style.height = 'auto';
            const maxHeight = 140; // approx 6 lines
            const newHeight = Math.min(textarea.scrollHeight, maxHeight);
            textarea.style.height = `${newHeight}px`;
            textarea.style.overflowY = textarea.scrollHeight > maxHeight ? 'auto' : 'hidden';
        }
    }, [input]);

    const processFiles = useCallback(async (fileList: FileList | File[]) => {
        const files = Array.from(fileList);
        if (files.length === 0) return;

        const nextAttachments: ChatAttachment[] = [];
        const notices: string[] = [];
        const current = attachmentsRef.current;
        let imageCount = current.filter((attachment) => attachment.kind === 'image').length;
        let totalTextBytes = current
            .filter((attachment) => attachment.kind === 'text')
            .reduce((sum, attachment) => sum + attachment.size, 0);
        let totalBinaryBytes = current
            .filter((attachment) => attachment.kind === 'image' || attachment.kind === 'document')
            .reduce((sum, attachment) => sum + attachment.size, 0);

        for (const file of files) {
            const ext = fileExtension(file.name);
            const mime = mimeForFile(file, ext);
            const mimeLower = mime.toLowerCase();
            const isImage = mime.startsWith('image/') || IMAGE_ATTACHMENT_EXTENSIONS.has(ext);
            const isDocument = DOCUMENT_ATTACHMENT_EXTENSIONS.has(ext)
                || mimeLower === 'application/pdf'
                || mimeLower === 'application/msword'
                || mimeLower === 'application/rtf'
                || mimeLower === 'text/rtf'
                || mimeLower.includes('officedocument')
                || mimeLower.startsWith('application/vnd.oasis.opendocument')
                || mimeLower.startsWith('application/vnd.ms-');
            if (isImage) {
                if (imageCount >= MAX_IMAGE_ATTACHMENTS) {
                    notices.push(t('chat.attachments.extraImageIgnored', { name: file.name }));
                    continue;
                }
                if (file.size > MAX_BINARY_ATTACHMENT_BYTES || totalBinaryBytes + file.size > MAX_TOTAL_BINARY_ATTACHMENT_BYTES) {
                    notices.push(t('chat.attachments.tooLarge', { name: file.name }));
                    continue;
                }
                try {
                    const dataUrl = await readAsDataUrl(file, mime);
                    let previewUrl = dataUrl;
                    try {
                        previewUrl = URL.createObjectURL(file);
                    } catch {
                        previewUrl = dataUrl;
                    }
                    nextAttachments.push({
                        id: attachmentIdForFile(file),
                        kind: 'image',
                        name: file.name,
                        mime,
                        size: file.size,
                        dataUrl,
                        previewUrl,
                    });
                    imageCount += 1;
                    totalBinaryBytes += file.size;
                } catch {
                    notices.push(t('chat.attachments.readFailed', { name: file.name }));
                }
                continue;
            }

            if (isDocument) {
                if (file.size > MAX_BINARY_ATTACHMENT_BYTES || totalBinaryBytes + file.size > MAX_TOTAL_BINARY_ATTACHMENT_BYTES) {
                    notices.push(t('chat.attachments.tooLarge', { name: file.name }));
                    continue;
                }
                try {
                    const dataUrl = await readAsDataUrl(file, mime);
                    nextAttachments.push({
                        id: attachmentIdForFile(file),
                        kind: 'document',
                        name: file.name,
                        mime,
                        size: file.size,
                        dataUrl,
                    });
                    totalBinaryBytes += file.size;
                } catch {
                    notices.push(t('chat.attachments.readFailed', { name: file.name }));
                }
                continue;
            }

            const isKnownText = mime.startsWith('text/') || TEXT_ATTACHMENT_EXTENSIONS.has(ext);
            const remainingBytes = Math.max(0, MAX_TOTAL_TEXT_ATTACHMENT_BYTES - totalTextBytes);
            if (remainingBytes <= 0) {
                notices.push(t('chat.attachments.tooLarge', { name: file.name }));
                continue;
            }
            if (!isKnownText && file.size > MAX_TEXT_ATTACHMENT_BYTES) {
                notices.push(t('chat.attachments.unsupported', { name: file.name }));
                continue;
            }

            const readBytes = Math.min(file.size, MAX_TEXT_ATTACHMENT_BYTES, remainingBytes);
            try {
                const text = await file.slice(0, readBytes).text();
                if (!looksLikeText(text)) {
                    notices.push(t('chat.attachments.unsupported', { name: file.name }));
                    continue;
                }
                const truncated = readBytes < file.size;
                nextAttachments.push({
                    id: attachmentIdForFile(file),
                    kind: 'text',
                    name: file.name,
                    mime,
                    size: file.size,
                    content: text,
                    truncated,
                });
                totalTextBytes += readBytes;
            } catch {
                notices.push(t('chat.attachments.readFailed', { name: file.name }));
            }
        }

        if (nextAttachments.length > 0) {
            setAttachments((prev) => [...prev, ...nextAttachments]);
        }
        if (notices.length > 0) {
            showAttachmentNotice(notices.slice(0, 2).join(' '));
        }
    }, [showAttachmentNotice, t]);

    const handleFileInput = (e: React.ChangeEvent<HTMLInputElement>) => {
        if (e.target.files) {
            processFiles(e.target.files);
        }
        e.target.value = '';
    };

    const removeAttachment = (id: string) => {
        setAttachments((prev) => {
            const target = prev.find((attachment) => attachment.id === id);
            revokeAttachmentPreviewUrl(target?.previewUrl);
            return prev.filter((attachment) => attachment.id !== id);
        });
    };

    const clearAttachments = () => {
        attachmentsRef.current.forEach((attachment) => {
            revokeAttachmentPreviewUrl(attachment.previewUrl);
        });
        setAttachments([]);
        if (fileInputRef.current) fileInputRef.current.value = '';
    };

    const buildRequestText = (messageText: string, currentAttachments: ChatAttachment[]) => {
        const trimmed = messageText.trim();
        if (currentAttachments.length === 0) return messageText;
        const attachmentLines = currentAttachments.map((attachment, index) => {
            const kind = attachment.kind === 'image'
                ? 'image'
                : attachment.kind === 'document'
                    ? 'document'
                    : 'text';
            return `${index + 1}. ${attachment.name} (${kind}, ${attachment.mime || 'unknown'}, ${formatBytes(attachment.size)})`;
        });
        return [
            "添付ファイルがあります。ユーザーが「この画像」「このファイル」「この資料」「このPDF」「これ」と言う場合は、下記の添付ファイルを指します。",
            attachmentLines.join('\n'),
            "",
            `ユーザー依頼: ${trimmed || '添付ファイルの内容を日本語で確認してください。'}`,
        ].join('\n');
    };

    const buildAttachmentPayloads = (currentAttachments: ChatAttachment[]): ChatAttachmentPayload[] => {
        return currentAttachments.flatMap<ChatAttachmentPayload>((attachment) => {
            if (attachment.kind === 'image' || attachment.kind === 'document') {
                if (!attachment.dataUrl) return [];
                return [{
                    kind: attachment.kind,
                    name: attachment.name,
                    mime: attachment.mime,
                    size: attachment.size,
                    data: attachment.dataUrl,
                }];
            }
            return [{
                kind: 'text',
                name: attachment.name,
                mime: attachment.mime,
                size: attachment.size,
                content: attachment.content || '',
                truncated: Boolean(attachment.truncated),
            }];
        });
    };

    const buildDisplayAttachments = (currentAttachments: ChatAttachment[]) => currentAttachments.map((attachment) => ({
        ...attachment,
        previewUrl: attachment.kind === 'image'
            ? attachment.dataUrl || attachment.previewUrl
            : attachment.previewUrl,
    }));

    const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
        const files = Array.from(e.clipboardData.files || []);
        if (files.length === 0) return;
        e.preventDefault();
        processFiles(files);
    };

    const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
        const files = Array.from(e.dataTransfer.files || []);
        if (files.length === 0) return;
        e.preventDefault();
        setDragActive(false);
        processFiles(files);
    };

    const handleStopGeneration = () => {
        if (editAbortPendingRef.current) return;
        abortControllerRef.current?.abort();
        abortControllerRef.current = null;
        setLoading(false);
        updateLastAssistantMessage((message) => ({
            ...message,
            content: message.content || (messageHasTimelineActivity(message) ? '' : t('chat.stopped')),
            isStreaming: false,
            rawDetails: {
                ...(message.rawDetails || {}),
                stopped: true,
            },
        }));
    };

    const handleClearConversation = () => {
        editAbortPendingRef.current = false;
        abortControllerRef.current?.abort();
        abortControllerRef.current = null;
        registeredAiJobIdsRef.current.clear();
        historyRestoreRequestSeqRef.current += 1;

        if (noticeTimerRef.current) {
            window.clearTimeout(noticeTimerRef.current);
            noticeTimerRef.current = null;
        }

        clearAttachments();
        void clearChatHistory();
        lastPersistedHistoryPayloadRef.current = null;
        historyHydratedRef.current = true;
        stickToBottomRef.current = true;
        setMessages([]);
        setInput('');
        setLoading(false);
        setAttachmentNotice(null);
        setPreviewTarget(null);
        setExpandedDetails(new Set());
        setExpandedThinking(new Set());
        setExpandedTraceThinking(new Set());
        setDragActive(false);
    };

    const handleCopyMessage = async (message: Message) => {
        const copied = await copyTextToClipboard(message.content || '');
        if (!copied) {
            console.warn('Failed to copy chat message content');
        }
    };

    const handleEditMessage = (messageIndex: number, message: Message) => {
        if (message.role !== 'user') return;

        if (loading) {
            editAbortPendingRef.current = true;
            abortControllerRef.current?.abort();
            abortControllerRef.current = null;
        }

        const restoredAttachments = (message.attachments || [])
            .map((attachment) => restoreAttachmentForEditing(attachment))
            .filter((attachment): attachment is ChatAttachment => Boolean(attachment));

        clearAttachments();
        if (restoredAttachments.length > 0) {
            setAttachments(restoredAttachments);
        }

        setMessages((prev) => prev.slice(0, messageIndex));
        setInput(message.content || '');
        setExpandedDetails((prev) => new Set(Array.from(prev).filter((index) => index < messageIndex)));
        setExpandedThinking((prev) => new Set(Array.from(prev).filter((index) => index < messageIndex)));
        setExpandedTraceThinking((prev) => new Set(Array.from(prev).filter((key) => {
            const [rawIndex] = key.split(':');
            return Number(rawIndex) < messageIndex;
        })));
        window.requestAnimationFrame(() => {
            const textarea = textareaRef.current;
            if (!textarea) return;
            focusComposer();
            const end = textarea.value.length;
            textarea.setSelectionRange(end, end);
        });
    };

    const handleSend = async (options?: {
        content?: string;
        attachments?: ChatAttachment[];
        requestText?: string;
        clearComposer?: boolean;
        suppressUserBubble?: boolean;
        internalHistoryEntries?: ChatHistoryEntry[];
    }) => {
        if (loading) {
            if (!options && !editAbortPendingRef.current) {
                handleStopGeneration();
            }
            return;
        }

        const currentInput = options?.content ?? input;
        const currentAttachments = options?.attachments ?? attachments;
        const internalHistoryEntries = (options?.internalHistoryEntries || []).filter(
            (entry): entry is ChatHistoryEntry => Boolean(entry && typeof entry.content === 'string' && entry.content.trim()),
        );
        if (!currentInput.trim() && currentAttachments.length === 0 && internalHistoryEntries.length === 0) return;
        if (!historyHydratedRef.current) {
            historyRestoreRequestSeqRef.current += 1;
            historyHydratedRef.current = true;
        }

        const currentImage = currentAttachments.find((attachment) => attachment.kind === 'image')?.dataUrl || null;
        const attachmentPayloads = buildAttachmentPayloads(currentAttachments);
        const displayAttachments = buildDisplayAttachments(currentAttachments);
        const requestText = options?.requestText ?? buildRequestText(currentInput, currentAttachments);
        const clearComposer = options?.clearComposer ?? true;
        const suppressUserBubble = options?.suppressUserBubble ?? false;
        const baseMessages = messagesRef.current;
        const targetSelectedFileUuid = selectedFileUuid?.trim() || undefined;
        const userMsg: Message = {
            role: 'user',
            content: currentInput,
            image: currentImage || undefined,
            attachments: displayAttachments,
        };
        const existingAssistantContent = suppressUserBubble
            ? [...baseMessages].reverse().find((message) => message.role === 'assistant')?.content || ''
            : '';
        const nextStreamingContent = suppressUserBubble && existingAssistantContent
            ? `${existingAssistantContent}${existingAssistantContent.endsWith('\n') ? '' : '\n'}`
            : '';

        if (clearComposer) {
            setInput('');
            clearAttachments();
        }
        stickToBottomRef.current = true;
        if (suppressUserBubble) {
            setMessages((prev) => {
                if (prev.length === 0) return prev;
                const next = [...prev];
                const lastIndex = next.length - 1;
                if (next[lastIndex].role === 'assistant') {
                    next[lastIndex] = {
                        ...next[lastIndex],
                        isStreaming: true,
                    };
                    return next;
                }
                return prev;
            });
        } else {
            const initialAssistantMsg: Message = { role: 'assistant', content: '', sources: [], presentedFiles: [], toolTrace: [], isStreaming: true };
            setMessages(prev => [...prev, userMsg, initialAssistantMsg]);
            void saveHistorySnapshot([...baseMessages, userMsg, initialAssistantMsg]);
        }
        setLoading(true);

        try {
            const abortController = new AbortController();
            abortControllerRef.current = abortController;
            const historyForRequest = [
                ...baseMessages,
                ...internalHistoryEntries,
            ]
                .slice(-8)
                .map((message) => ({ role: message.role, content: message.content }));
            const response = await fetch('/api/fs/ai/chat', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Accept': 'text/event-stream',
                },
                signal: abortController.signal,
                body: JSON.stringify({
                    text: requestText,
                    image: currentImage,
                    attachments: attachmentPayloads,
                    history: historyForRequest,
                    selected_file_uuid: targetSelectedFileUuid
                })
            });

            if (!response.ok) throw new Error('Network response was not ok');

            const reader = response.body?.getReader();
            const decoder = new TextDecoder();
            const fullContentRef = { current: nextStreamingContent };
            let buffer = '';
            let doneStreaming = false;

            if (reader) {
                while (true) {
                    const { done, value } = await reader.read();
                    if (value) {
                        buffer += decoder.decode(value, { stream: true });
                    }

                    while (true) {
                        const eventBoundary = buffer.indexOf('\n\n');
                        if (eventBoundary === -1) break;

                        const rawEvent = buffer.slice(0, eventBoundary).trim();
                        buffer = buffer.slice(eventBoundary + 2);
                        if (!rawEvent) continue;

                        const dataLines = rawEvent
                            .split('\n')
                            .filter((line) => line.startsWith('data:'))
                            .map((line) => line.slice(5).trimStart());
                        const dataStr = dataLines.join('\n').trim();
                        if (!dataStr) continue;

                        try {
                            const parsed = JSON.parse(dataStr);
                            if (parsed.type === 'done') {
                                doneStreaming = true;
                                break;
                            }
                            applyStreamPayload(parsed, fullContentRef);
                        } catch (e) {
                            console.warn('Streaming parse error:', e, dataStr);
                        }
                    }

                    if (done || doneStreaming) break;
                }
            }

            // Mark as finished
            updateLastAssistantMessage((message) => ({
                ...message,
                isStreaming: false
            }));
        } catch (err) {
            if ((err instanceof DOMException && err.name === 'AbortError') || (err as { name?: string })?.name === 'AbortError') {
                if (editAbortPendingRef.current) {
                    return;
                }
                updateLastAssistantMessage((message) => ({
                    ...message,
                    content: message.content || (messageHasTimelineActivity(message) ? '' : t('chat.stopped')),
                    isStreaming: false,
                    rawDetails: {
                        ...(message.rawDetails || {}),
                        stopped: true,
                    },
                }));
                return;
            }
            console.error('Chat error:', err);
            updateLastAssistantMessage((message) => ({
                ...message,
                content: t('chat.errors.failedToConnect'),
                isStreaming: false
            }));
        } finally {
            if (editAbortPendingRef.current) {
                editAbortPendingRef.current = false;
            }
            abortControllerRef.current = null;
            setLoading(false);
        }
    };

    const subtitle = aiStatus?.models?.chat?.model && aiStatus.models.chat.model !== 'none'
        ? `${aiStatus.models.chat.provider}/${aiStatus.models.chat.model}`
        : t('chat.subtitle');

    const openPresentedFilePreview = (file: PresentedFileItem) => {
        const uuid = file.uuid?.trim();
        if (!uuid || file.is_dir) return;
        const filename = file.filename || file.path || 'File';
        const requestSeq = ++previewRequestSeqRef.current;
        void (async () => {
            // Resolve the full inode so the overlay takes the same path as the
            // regular explorer preview (storage_mode, size, mime, preview URLs).
            const inode = await resolvePresentedFileInode(uuid);
            if (previewRequestSeqRef.current !== requestSeq) return;
            setPreviewTarget({ uuid, filename, inode });
        })();
    };

    const closePreview = useCallback(() => {
        if (previewHistoryActiveRef.current) {
            // Consume the history entry we pushed; the popstate handler closes the preview.
            window.history.back();
        } else {
            setPreviewTarget(null);
        }
    }, []);

    const previewOpen = Boolean(previewTarget);
    useEffect(() => {
        if (!previewOpen) return;
        window.history.pushState({ ...(window.history.state ?? {}), aiChatPreview: true }, '', window.location.href);
        previewHistoryActiveRef.current = true;
        const handlePopState = () => {
            previewHistoryActiveRef.current = false;
            setPreviewTarget(null);
        };
        window.addEventListener('popstate', handlePopState);
        return () => {
            window.removeEventListener('popstate', handlePopState);
            if (previewHistoryActiveRef.current) {
                // Preview closed without a popstate (cleared programmatically or
                // component unmounted): drop the stray history entry.
                previewHistoryActiveRef.current = false;
                window.history.back();
            }
        };
    }, [previewOpen]);

    const openPresentedFileInExplorer = (file: PresentedFileItem) => {
        if (!file.uuid?.trim()) return;
        const url = new URL(window.location.href);
        url.searchParams.set(file.is_dir ? 'dir' : 'file', file.uuid);
        url.searchParams.delete(file.is_dir ? 'file' : 'dir');
        window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
        onNavigate?.('explorer');
    };

    const toggleDetails = (index: number) => {
        setExpandedDetails((prev) => {
            const next = new Set(prev);
            if (next.has(index)) {
                next.delete(index);
            } else {
                next.add(index);
            }
            return next;
        });
    };

    const toggleThinking = (index: number) => {
        setExpandedThinking((prev) => {
            const next = new Set(prev);
            if (next.has(index)) {
                next.delete(index);
            } else {
                next.add(index);
            }
            return next;
        });
    };

    const toggleTraceThinking = (key: string) => {
        setExpandedTraceThinking((prev) => {
            const next = new Set(prev);
            if (next.has(key)) {
                next.delete(key);
            } else {
                next.add(key);
            }
            return next;
        });
    };

    const latestThinkingLine = (text = '') => {
        const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        const lines = normalized.split('\n');
        for (let index = lines.length - 1; index >= 0; index -= 1) {
            if (lines[index].trim()) return lines[index];
        }
        return lines[lines.length - 1] || '';
    };

    const buildMessageRawDetails = (message: Message): Record<string, unknown> => {
        const raw = message.rawDetails as Record<string, any> | undefined;
        const rawOutputs = raw?.raw_outputs && typeof raw.raw_outputs === 'object'
            ? raw.raw_outputs as Record<string, any>
            : null;
        const transcript = Array.isArray(rawOutputs?.transcript) ? rawOutputs.transcript : [];
        const transcriptToolCalls = transcript.flatMap((step: any) => step?.parsed?.tool_calls || []);
        const transcriptToolResults = transcript.flatMap((step: any) => step?.tool_results || []);
        const timelineThinking = (message.toolTrace || [])
            .filter((trace) => trace.type === 'thinking')
            .map((trace) => trace.content || '')
            .join('');
        const answer = rawOutputs?.answer && typeof rawOutputs.answer === 'object'
            ? {
                ...rawOutputs.answer,
                content: rawOutputs.answer.content ?? message.content,
            }
            : {
                mode: message.isStreaming ? 'streaming' : 'streamed_tokens',
                content: rawOutputs?.final_answer ?? message.content,
            };
        const enrichedRawOutputs = rawOutputs
            ? {
                ...rawOutputs,
                answer,
            }
            : null;
        return {
            llm_raw_outputs: {
                planner: rawOutputs?.planner?.raw_output ?? null,
                steps: transcript.map((step: any) => ({
                    step: step?.step,
                    response: step?.llm_raw_response,
                })),
                answer: answer.content,
            },
            tool_calls: rawOutputs?.tool_calls ?? transcriptToolCalls,
            tool_results: rawOutputs?.tool_results ?? transcriptToolResults,
            raw_outputs: enrichedRawOutputs,
            tool_plan: raw?.tool_plan ?? null,
            query_profile: raw?.query_profile ?? null,
            tool_trace: message.toolTrace || raw?.tool_trace || [],
            thinking: message.thinking || timelineThinking || raw?.thinking || rawOutputs?.thinking || '',
            context: message.context || raw?.context || '',
            sources: message.sources || raw?.sources || [],
            presented_files: message.presentedFiles || raw?.presented_files || [],
            final_streamed_text: message.content,
        };
    };

    const renderAttachments = (items: ChatAttachment[] = [], compact = false) => {
        if (items.length === 0) return null;
        return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: compact ? 0 : '12px' }}>
                {items.map((attachment) => {
                    if (attachment.kind === 'image') {
                        const previewSource = attachment.previewUrl || attachment.dataUrl;
                        return (
                            <div
                                key={attachment.id}
                                style={{
                                    borderRadius: '8px',
                                    overflow: 'hidden',
                                    border: '1px solid var(--border-color)',
                                    background: 'rgba(255,255,255,0.03)',
                                    width: compact ? '104px' : 'min(360px, 100%)',
                                    position: 'relative',
                                }}
                            >
                                {previewSource ? (
                                    <img
                                        src={previewSource}
                                        alt={attachment.name}
                                        style={{ width: '100%', maxHeight: compact ? '104px' : '300px', objectFit: 'cover', display: 'block' }}
                                    />
                                ) : (
                                    <div
                                        style={{
                                            width: '100%',
                                            height: compact ? '104px' : '180px',
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            flexDirection: 'column',
                                            gap: '6px',
                                            background: 'rgba(255,255,255,0.03)',
                                            color: 'var(--text-muted)',
                                        }}
                                    >
                                        <ImageIcon size={20} />
                                        <span style={{ fontSize: '12px', textAlign: 'center', padding: '0 8px', overflowWrap: 'anywhere' }}>
                                            {attachment.name}
                                        </span>
                                    </div>
                                )}
                                {!compact && (
                                    <div style={{ padding: '6px 8px', fontSize: '11px', color: 'var(--text-muted)' }}>
                                        {attachment.name} · {formatBytes(attachment.size)}
                                    </div>
                                )}
                            </div>
                        );
                    }

                    const preview = attachment.kind === 'text'
                        ? (attachment.content || '').replace(/\s+/g, ' ').trim().slice(0, 180)
                        : '';
                    return (
                        <div
                            key={attachment.id}
                            style={{
                                borderRadius: '8px',
                                border: '1px solid var(--border-color)',
                                background: 'rgba(255,255,255,0.03)',
                                padding: '8px 10px',
                                display: 'flex',
                                gap: '8px',
                                alignItems: 'flex-start',
                                minWidth: 0,
                            }}
                        >
                            <FileText size={14} style={{ flexShrink: 0, marginTop: '2px', color: 'var(--text-muted)' }} />
                            <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: '3px' }}>
                                <div style={{ fontSize: '12px', fontWeight: 700, overflowWrap: 'anywhere' }}>
                                    {attachment.name}
                                </div>
                                <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                                    {formatBytes(attachment.size)}{attachment.truncated ? ` · ${t('chat.attachments.truncated')}` : ''}
                                    {attachment.kind === 'document' ? ` · ${t('chat.attachments.document')}` : ''}
                                </div>
                                {!compact && preview && (
                                    <div style={{ fontSize: '11px', color: 'var(--text-muted)', overflowWrap: 'anywhere' }}>
                                        {preview}
                                    </div>
                                )}
                            </div>
                        </div>
                    );
                })}
            </div>
        );
    };

    const renderThinkingStream = (message: Message, index: number) => {
        const text = message.thinking || '';
        if (!text.trim()) return null;
        const expanded = expandedThinking.has(index);
        const displayText = expanded ? text.trimEnd() : latestThinkingLine(text);
        return (
            <div
                role="button"
                tabIndex={0}
                aria-expanded={expanded}
                aria-label={t('chat.thinking')}
                onClick={() => toggleThinking(index)}
                onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        toggleThinking(index);
                    }
                }}
                style={{
                    width: isMobile ? '100%' : '34rem',
                    maxWidth: '100%',
                    boxSizing: 'border-box',
                    color: 'rgba(148, 163, 184, 0.82)',
                    background: 'rgba(148, 163, 184, 0.07)',
                    border: '1px solid rgba(148, 163, 184, 0.14)',
                    borderRadius: '6px',
                    padding: '6px 8px',
                    fontSize: '12px',
                    lineHeight: 1.45,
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
                    transition: 'opacity 120ms ease, border-color 120ms ease, background 120ms ease',
                }}
            >
                {displayText}
            </div>
        );
    };

    const renderPresentedFiles = (items: PresentedFileItem[] = []) => {
        if (items.length === 0) return null;
        return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '10px' }}>
                <div style={{ fontSize: '12px', fontWeight: 700, color: 'var(--text-muted)' }}>
                    {t('chat.presentedFiles.title')}
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                    {items.map((file) => {
                        const canOpen = Boolean(file.uuid?.trim());
                        const canPreview = canOpen && !file.is_dir;
                        const key = file.path || file.uuid || file.filename;
                        return (
                            <div
                                key={key}
                                style={{
                                    flex: '1 1 300px',
                                    minWidth: '220px',
                                    maxWidth: '100%',
                                    border: '1px solid var(--border-color)',
                                    borderRadius: '8px',
                                    background: 'rgba(255,255,255,0.03)',
                                    padding: '10px 12px',
                                    display: 'flex',
                                    alignItems: 'flex-start',
                                    justifyContent: 'space-between',
                                    gap: '10px',
                                }}
                            >
                                <button
                                    type="button"
                                    onClick={() => openPresentedFilePreview(file)}
                                    disabled={!canPreview}
                                    style={{
                                        minWidth: 0,
                                        flex: 1,
                                        border: 'none',
                                        background: 'transparent',
                                        color: 'var(--text-primary)',
                                        padding: 0,
                                        textAlign: 'left',
                                        cursor: canPreview ? 'pointer' : 'default',
                                        display: 'flex',
                                        gap: '10px',
                                        alignItems: 'flex-start',
                                    }}
                                >
                                    <span
                                        style={{
                                            width: '44px',
                                            height: '44px',
                                            flexShrink: 0,
                                            borderRadius: '6px',
                                            overflow: 'hidden',
                                            background: 'rgba(255,255,255,0.04)',
                                            border: '1px solid var(--border-color)',
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                        }}
                                    >
                                        <Thumbnail file={presentedFileToInode(file)} size={44} />
                                    </span>
                                    <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: '3px' }}>
                                        <span style={{ fontSize: '13px', fontWeight: 700, overflowWrap: 'anywhere' }}>
                                            {file.filename || file.path}
                                        </span>
                                        <span style={{ fontSize: '11px', color: 'var(--text-muted)', overflowWrap: 'anywhere' }}>
                                            {file.path}
                                        </span>
                                        {file.note && (
                                            <span style={{ fontSize: '11px', color: 'var(--text-muted)', overflowWrap: 'anywhere' }}>
                                                {file.note}
                                            </span>
                                        )}
                                    </span>
                                </button>
                                <button
                                    type="button"
                                    onClick={() => openPresentedFileInExplorer(file)}
                                    disabled={!canOpen}
                                    aria-label={t('chat.presentedFiles.openInExplorer')}
                                    style={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        border: 'none',
                                        background: 'transparent',
                                        color: canOpen ? 'var(--accent-primary)' : 'var(--text-muted)',
                                        padding: '3px',
                                        cursor: canOpen ? 'pointer' : 'not-allowed',
                                    }}
                                >
                                    <ExternalLink size={13} />
                                </button>
                            </div>
                        );
                    })}
                </div>
            </div>
        );
    };

    const renderAttachmentComposer = () => {
        if (attachments.length === 0 && !attachmentNotice) return null;
        return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: '12px' }}>
                {attachmentNotice && (
                    <div
                        role="status"
                        style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '8px',
                            border: '1px solid rgba(251, 191, 36, 0.28)',
                            background: 'rgba(251, 191, 36, 0.08)',
                            color: '#fde68a',
                            borderRadius: '8px',
                            padding: '8px 10px',
                            fontSize: '12px',
                        }}
                    >
                        <AlertTriangle size={14} />
                        <span>{attachmentNotice}</span>
                    </div>
                )}
                {attachments.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                        {attachments.map((attachment) => (
                            <div
                                key={attachment.id}
                                style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: '8px',
                                    border: '1px solid var(--border-color)',
                                    background: 'rgba(255,255,255,0.03)',
                                    borderRadius: '8px',
                                    padding: attachment.kind === 'image' ? '6px 40px 6px 6px' : '8px 40px 8px 10px',
                                    maxWidth: '280px',
                                    position: 'relative',
                                    overflow: 'hidden',
                                }}
                            >
                                {attachment.kind === 'image' ? (
                                    <img
                                        src={attachment.previewUrl || attachment.dataUrl}
                                        alt={attachment.name}
                                        style={{ width: '44px', height: '44px', objectFit: 'cover', borderRadius: '6px' }}
                                    />
                                ) : (
                                    <FileText size={16} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                                )}
                                <div style={{ minWidth: 0, flex: 1 }}>
                                    <div style={{ fontSize: '12px', color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                        {attachment.name}
                                    </div>
                                    <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                                        {attachment.kind === 'image'
                                            ? t('chat.attachments.image')
                                            : attachment.kind === 'document'
                                                ? t('chat.attachments.document')
                                                : t('chat.attachments.text')} · {formatBytes(attachment.size)}
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    onPointerDown={(event) => {
                                        event.stopPropagation();
                                    }}
                                    onClick={(event) => {
                                        event.preventDefault();
                                        event.stopPropagation();
                                        removeAttachment(attachment.id);
                                    }}
                                    aria-label={t('chat.attachments.remove')}
                                    title={t('chat.attachments.remove')}
                                    style={{
                                        position: 'absolute',
                                        top: '6px',
                                        right: '6px',
                                        width: '28px',
                                        height: '28px',
                                        border: '1px solid rgba(255,255,255,0.08)',
                                        borderRadius: '999px',
                                        background: 'rgba(15, 23, 42, 0.72)',
                                        color: 'var(--text-primary)',
                                        cursor: 'pointer',
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        padding: 0,
                                        zIndex: 1,
                                        flexShrink: 0,
                                        touchAction: 'manipulation',
                                    }}
                                >
                                    <X size={14} />
                                </button>
                            </div>
                        ))}
                    </div>
                )}
            </div>
        );
    };

    const renderCapabilityGuide = () => {
        if (!guideOpen) return null;
        const sections = t('chat.capabilities.sections', { returnObjects: true }) as Array<{ title: string; body: string }>;
        const visibility = [
            true,
            true,
            true,
            true,
            shellConfig?.media_conversion_enabled !== false,
            shellConfig?.image_upscale_enabled !== false,
            true,
        ];
        const visibleSections = Array.isArray(sections)
            ? sections.filter((_, index) => visibility[index] ?? true)
            : [];
        if (visibleSections.length === 0) return null;
        return (
            <div
                style={{
                    border: '1px solid var(--border-color)',
                    background: 'rgba(255,255,255,0.025)',
                    borderRadius: '8px',
                    padding: '14px',
                    display: 'grid',
                    gridTemplateColumns: isMobile ? '1fr' : 'repeat(2, minmax(0, 1fr))',
                    gap: '12px',
                }}
            >
                {visibleSections.map((section) => (
                    <div key={section.title} style={{ display: 'flex', gap: '10px', alignItems: 'flex-start', minWidth: 0 }}>
                        <Sparkles size={14} style={{ color: 'var(--accent-primary)', flexShrink: 0, marginTop: '3px' }} />
                        <div style={{ minWidth: 0 }}>
                            <div style={{ fontSize: '13px', fontWeight: 700, color: 'var(--text-primary)', marginBottom: '3px' }}>
                                {section.title}
                            </div>
                            <div style={{ fontSize: '12px', lineHeight: 1.5, color: 'var(--text-muted)' }}>
                                {section.body}
                            </div>
                        </div>
                    </div>
                ))}
            </div>
        );
    };

    const renderToolTrace = (traces: ToolTraceItem[], messageIndex: number) => {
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
                <div
                    key={`thinking-${trace.step ?? 'x'}-${traceIndex}`}
                    role="button"
                    tabIndex={0}
                    aria-expanded={expanded}
                    aria-label={t('chat.thinking')}
                    onClick={() => toggleTraceThinking(key)}
                    onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            toggleTraceThinking(key);
                        }
                    }}
                    style={{
                        width: isMobile ? '100%' : '34rem',
                        maxWidth: '100%',
                        boxSizing: 'border-box',
                        color: 'rgba(148, 163, 184, 0.86)',
                        background: 'rgba(148, 163, 184, 0.06)',
                        border: '1px solid rgba(148, 163, 184, 0.14)',
                        borderRadius: '8px',
                        padding: '6px 8px',
                        fontSize: '12px',
                        lineHeight: 1.45,
                        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                        cursor: 'pointer',
                        maxHeight: expanded ? '180px' : 'calc(1.45em + 12px)',
                        overflow: expanded ? 'auto' : 'hidden',
                        whiteSpace: expanded ? 'pre-wrap' : 'nowrap',
                        textOverflow: expanded ? undefined : 'ellipsis',
                        wordBreak: 'break-word',
                        opacity: expanded ? 0.94 : 0.72,
                        transition: 'opacity 120ms ease, border-color 120ms ease, background 120ms ease',
                    }}
                >
                    <span style={{ color: 'rgba(203, 213, 225, 0.72)', fontWeight: 700, marginRight: '8px' }}>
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
                        borderRadius: '12px',
                        border: '1px solid var(--border-color)',
                        background: 'rgba(255,255,255,0.025)',
                        padding: '8px 10px',
                        color: 'var(--text-primary)',
                        fontSize: '14px',
                        lineHeight: 1.6,
                    }}
                >
                    <GrowiMarkdownPreview content={content} variant="dark" normalizeMathDelimiters />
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
                <div style={{ marginTop: '8px' }}>
                    <div className="ai-tool-progress-track">
                        <div
                            className={isRunning && trace.type === 'tool_start' && !imageUpscaleTool ? 'ai-tool-progress-bar is-indeterminate' : ''}
                            style={{
                                width: isRunning && !imageUpscaleTool ? '45%' : `${percent}%`,
                                height: '100%',
                                borderRadius: '999px',
                                background: isError ? '#f87171' : isCompleted ? '#34d399' : '#60a5fa',
                            }}
                        />
                    </div>
                    <div style={{ marginTop: '4px', color: 'var(--text-muted)' }}>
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
                <div style={{ marginTop: '8px', display: 'flex', flexDirection: 'column', gap: '6px', width: '100%', minWidth: 0 }}>
                    {trace.jobs.map((job) => {
                        const jobId = String(job.job_id || job.id || '');
                        const tracked = conversionJobs.find((item) => item.id === jobId);
                        const status = tracked ? getStatusString(tracked.status) : 'Pending';
                        const progress = Math.max(0, Math.min(100, tracked?.progress ?? 0));
                        const failed = status === 'Failed' || status === 'Cancelled';
                        const complete = status === 'Completed';
                        return (
                            <div
                                key={jobId || `${job.source_path || job.source_label}-${job.target_format}`}
                                style={{ display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0 }}
                            >
                                <div
                                    style={{
                                        display: 'flex',
                                        justifyContent: 'space-between',
                                        gap: '8px',
                                        color: 'var(--text-muted)',
                                        width: '100%',
                                        minWidth: 0,
                                        alignItems: 'baseline',
                                    }}
                                >
                                    <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                        {job.source_path || job.source_label || t('chat.progress.ffmpegJob')}
                                    </span>
                                    <span style={{ whiteSpace: 'nowrap' }}>
                                        {status} · {Math.round(progress)}%
                                    </span>
                                </div>
                                <div className="ai-tool-progress-track">
                                    <div
                                        style={{
                                            width: `${complete ? 100 : progress}%`,
                                            height: '100%',
                                            borderRadius: '999px',
                                            background: failed ? '#f87171' : complete ? '#34d399' : '#60a5fa',
                                            transition: 'width 0.2s ease',
                                        }}
                                    />
                                </div>
                            </div>
                        );
                    })}
                </div>
            );
        };

        const renderPendingOperation = (trace: ToolTraceItem, traceIndex: number) => {
            const operation = trace.pending_operation;
            const result = trace.operation_result;
            const status = trace.operation_status || (result ? 'executed' : operation ? 'pending' : undefined);
            if (!operation && !result && !trace.operation_error) return null;

            const preview = operation?.preview || {};
            const warning = preview.warning || (operation?.kind === 'delete_file' ? t('chat.operations.deleteWarning') : '');
            const busy = status === 'executing';
            const executed = status === 'executed';
            const rejected = status === 'rejected';

            return (
                <div
                    style={{
                        marginTop: '8px',
                        borderRadius: '8px',
                        border: '1px solid rgba(251, 191, 36, 0.3)',
                        background: 'rgba(251, 191, 36, 0.08)',
                        padding: '9px',
                        color: 'var(--text-primary)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '7px',
                    }}
                >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 700 }}>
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
                    </div>
                    {(preview.summary || trace.operation_summary) && (
                        <div style={{ color: 'var(--text-muted)', overflowWrap: 'anywhere' }}>
                            {preview.summary || trace.operation_summary}
                        </div>
                    )}
                    {warning && status !== 'executed' && (
                        <div style={{ color: '#fde68a' }}>{warning}</div>
                    )}
                    {operation?.target?.path && (
                        <div style={{ color: 'var(--text-muted)', overflowWrap: 'anywhere' }}>
                            {t('chat.operations.target')}: {operation.target.path}
                        </div>
                    )}
                    {trace.operation_error && (
                        <div style={{ color: '#fecaca', overflowWrap: 'anywhere' }}>{trace.operation_error}</div>
                    )}
                    {result?.target?.path && (
                        <div style={{ color: 'var(--text-muted)', overflowWrap: 'anywhere' }}>
                            {t('chat.operations.resultPath')}: {result.target.path}
                        </div>
                    )}
                    {operation && status === 'pending' && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                            <button
                                type="button"
                                onClick={() => executePendingOperation(messageIndex, traceIndex, operation)}
                                style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '6px',
                                    border: '1px solid rgba(52, 211, 153, 0.35)',
                                    background: 'rgba(52, 211, 153, 0.14)',
                                    color: '#bbf7d0',
                                    borderRadius: '8px',
                                    padding: '6px 9px',
                                    cursor: 'pointer',
                                    fontSize: '12px',
                                }}
                            >
                                <Check size={13} />
                                {t('chat.operations.execute')}
                            </button>
                            <button
                                type="button"
                                onClick={() => rejectPendingOperation(messageIndex, traceIndex, operation)}
                                style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '6px',
                                    border: '1px solid var(--border-color)',
                                    background: 'rgba(255,255,255,0.03)',
                                    color: 'var(--text-muted)',
                                    borderRadius: '8px',
                                    padding: '6px 9px',
                                    cursor: 'pointer',
                                    fontSize: '12px',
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

        const renderSearchImages = (trace: ToolTraceItem) => {
            if (!trace.images || trace.images.length === 0) return null;
            return (
                <div style={{ marginTop: '8px', display: 'flex', flexDirection: 'column', gap: isMobile ? '6px' : '8px', width: '100%', minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--text-muted)', fontSize: '11px', fontWeight: 700 }}>
                        <ImageIcon size={13} />
                        <span>{t('chat.toolTrace.images')}</span>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: searchImageGridColumns, gap: isMobile ? '3px' : '8px', width: '100%', minWidth: 0 }}>
                        {trace.images.map((image, imageIndex) => {
                            const previewSource = image.thumbnail_url || image.image_url;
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
                                        border: '1px solid rgba(148, 163, 184, 0.18)',
                                        borderRadius: isMobile ? '8px' : '10px',
                                        background: 'rgba(255,255,255,0.04)',
                                        overflow: 'hidden',
                                        minWidth: 0,
                                        width: '100%',
                                    }}
                                >
                                    <div style={{ position: 'relative', aspectRatio: isMobile ? '1 / 1' : '4 / 3', background: 'rgba(255,255,255,0.03)' }}>
                                        {previewSource ? (
                                            <img
                                                src={previewSource}
                                                alt={title}
                                                loading="lazy"
                                                onError={(event) => {
                                                    const imageElement = event.currentTarget;
                                                    if (imageElement.dataset.fallbackApplied === 'true') return;
                                                    if (imageElement.src !== image.image_url && image.image_url) {
                                                        imageElement.dataset.fallbackApplied = 'true';
                                                        imageElement.src = image.image_url;
                                                    }
                                                }}
                                                style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                                            />
                                        ) : (
                                            <div
                                                style={{
                                                    width: '100%',
                                                    height: '100%',
                                                    display: 'flex',
                                                    alignItems: 'center',
                                                    justifyContent: 'center',
                                                    color: 'var(--text-muted)',
                                                }}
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
                                                    borderRadius: '999px',
                                                    padding: '4px',
                                                    background: 'rgba(15, 23, 42, 0.72)',
                                                    color: 'white',
                                                }}
                                                >
                                                <ExternalLink size={isMobile ? 10 : 11} />
                                            </div>
                                        )}
                                    </div>
                                    {!isMobile && (
                                        <div style={{ padding: '8px 10px 9px', display: 'flex', flexDirection: 'column', gap: '3px', minWidth: 0 }}>
                                            <div style={{ fontSize: '12px', fontWeight: 700, color: 'var(--text-primary)', overflowWrap: 'anywhere', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                                                {title}
                                            </div>
                                            {(image.engine || image.category) && (
                                                <div style={{ fontSize: '11px', color: 'var(--text-muted)', overflowWrap: 'anywhere' }}>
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

        return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginBottom: '10px', width: '100%', minWidth: 0 }}>
                {traces.map((trace, traceIndex) => {
                    if (trace.type === 'thinking') {
                        return renderTraceThinking(trace, traceIndex);
                    }
                    if (trace.type === 'assistant_text') {
                        return renderAssistantText(trace, traceIndex);
                    }
                    const tone = trace.type === 'tool_error'
                        ? {
                            border: 'rgba(248, 113, 113, 0.28)',
                            background: 'rgba(248, 113, 113, 0.08)',
                            color: '#fecaca',
                        }
                        : trace.type === 'tool_result'
                            ? {
                                border: 'rgba(52, 211, 153, 0.28)',
                                background: 'rgba(52, 211, 153, 0.08)',
                                color: '#bbf7d0',
                            }
                            : {
                                border: 'rgba(96, 165, 250, 0.28)',
                                background: 'rgba(96, 165, 250, 0.08)',
                                color: '#bfdbfe',
                            };

                    return (
                        <div
                            key={`${trace.tool}-${trace.type}-${traceIndex}`}
                            style={{
                                width: '100%',
                                minWidth: 0,
                                borderRadius: '10px',
                                border: `1px solid ${tone.border}`,
                                background: tone.background,
                                padding: '8px 10px',
                                color: tone.color,
                                fontSize: '11px',
                                lineHeight: 1.5,
                            }}
                        >
                            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', alignItems: 'center', width: '100%', minWidth: 0, flexWrap: 'wrap' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, flex: '1 1 0' }}>
                                    <span style={{ fontWeight: 700 }}>{trace.label || trace.tool}</span>
                                    {trace.detail && (
                                        <span style={{ color: 'var(--text-muted)', overflowWrap: 'anywhere', minWidth: 0 }}>{trace.detail}</span>
                                    )}
                                </div>
                                {typeof trace.duration_ms === 'number' && (
                                    <span style={{ color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{trace.duration_ms} ms</span>
                                )}
                            </div>
                            {trace.summary && (
                                <div style={{ marginTop: '4px', color: 'var(--text-primary)' }}>{trace.summary}</div>
                            )}
                            {trace.error && (
                                <div style={{ marginTop: '4px', color: '#fecaca' }}>{trace.error}</div>
                            )}
                            {renderSearchImages(trace)}
                            {renderInlineProgress(trace)}
                            {renderFfmpegJobs(trace)}
                            {renderPendingOperation(trace, traceIndex)}
                            {trace.tool.startsWith('yt_dlp_download') && trace.uploaded_count !== undefined && trace.type === 'tool_result' && (
                                <div style={{ marginTop: '6px', color: 'var(--text-muted)' }}>
                                    {t('chat.progress.savedFiles', { count: trace.uploaded_count })}
                                </div>
                            )}
                            {(trace.source_path || trace.source_label || trace.target_format || typeof trace.save_to_storage === 'boolean' || (trace.tool === 'image_upscale' && (trace.job_id || trace.model_id || trace.scale || trace.output_filename))) && (
                                <div style={{ marginTop: '6px', display: 'flex', flexDirection: 'column', gap: '3px', color: 'var(--text-muted)' }}>
                                    {trace.tool === 'image_upscale' && (trace.job_id || trace.model_id || trace.scale || trace.output_filename) && (
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                                            <div style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-primary)' }}>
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
                                                gap: '4px',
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
                })}
            </div>
        );
    };

    const renderMessageDetails = (message: Message, index: number) => {
        if (message.role !== 'assistant') return null;
        const expanded = expandedDetails.has(index);
        return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', alignItems: 'flex-start' }}>
                <button
                    type="button"
                    onClick={() => toggleDetails(index)}
                    aria-expanded={expanded}
                    style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                        border: '1px solid var(--border-color)',
                        background: 'rgba(255,255,255,0.025)',
                        color: 'var(--text-muted)',
                        borderRadius: '8px',
                        padding: '6px 8px',
                        fontSize: '12px',
                        lineHeight: 1,
                        cursor: 'pointer',
                    }}
                >
                    <Code2 size={14} />
                    <span>{expanded ? t('chat.details.hide') : t('chat.details.show')}</span>
                    {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                </button>
                {expanded && (
                    <pre
                        style={{
                            width: '100%',
                            maxWidth: '100%',
                            maxHeight: '360px',
                            overflow: 'auto',
                            margin: 0,
                            padding: '12px',
                            borderRadius: '8px',
                            border: '1px solid var(--border-color)',
                            background: 'rgba(0,0,0,0.24)',
                            color: 'var(--text-primary)',
                            fontSize: '11px',
                            lineHeight: 1.5,
                            whiteSpace: 'pre-wrap',
                            overflowWrap: 'anywhere',
                            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                        }}
                    >
                        {JSON.stringify(buildMessageRawDetails(message), null, 2)}
                    </pre>
                )}
            </div>
        );
    };

    const renderUserMessageActions = (message: Message, index: number) => {
        if (message.role !== 'user') return null;

        const actionButtonStyle: React.CSSProperties = {
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '0',
            border: '1px solid var(--border-color)',
            background: 'rgba(255,255,255,0.03)',
            color: 'var(--text-muted)',
            borderRadius: '999px',
            padding: '0',
            width: '32px',
            height: '32px',
            minWidth: '32px',
            cursor: 'pointer',
            fontSize: '11px',
            lineHeight: 1,
            whiteSpace: 'nowrap',
            transition: 'color 0.15s ease, border-color 0.15s ease, background 0.15s ease',
        };

        return (
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '6px' }}>
                <button
                    type="button"
                    onClick={() => void handleCopyMessage(message)}
                    aria-label={t('chat.copyMessage')}
                    title={t('chat.copyMessage')}
                    style={actionButtonStyle}
                    onMouseOver={(event) => {
                        event.currentTarget.style.color = 'var(--text-primary)';
                        event.currentTarget.style.borderColor = 'rgba(255,255,255,0.18)';
                        event.currentTarget.style.background = 'rgba(255,255,255,0.06)';
                    }}
                    onMouseOut={(event) => {
                        event.currentTarget.style.color = 'var(--text-muted)';
                        event.currentTarget.style.borderColor = 'var(--border-color)';
                        event.currentTarget.style.background = 'rgba(255,255,255,0.03)';
                    }}
                >
                    <Copy size={14} />
                </button>
                <button
                    type="button"
                    onClick={() => handleEditMessage(index, message)}
                    aria-label={t('chat.editMessage')}
                    title={t('chat.editMessage')}
                    style={actionButtonStyle}
                    onMouseOver={(event) => {
                        event.currentTarget.style.color = 'var(--text-primary)';
                        event.currentTarget.style.borderColor = 'rgba(255,255,255,0.18)';
                        event.currentTarget.style.background = 'rgba(255,255,255,0.06)';
                    }}
                    onMouseOut={(event) => {
                        event.currentTarget.style.color = 'var(--text-muted)';
                        event.currentTarget.style.borderColor = 'var(--border-color)';
                        event.currentTarget.style.background = 'rgba(255,255,255,0.03)';
                    }}
                >
                    <Pencil size={14} />
                </button>
            </div>
        );
    };

    return (
        <div
            className="animate-fade"
            onDragOver={(e) => {
                if (Array.from(e.dataTransfer.types).includes('Files')) {
                    e.preventDefault();
                    setDragActive(true);
                }
            }}
            onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    setDragActive(false);
                }
            }}
            onDrop={handleDrop}
            style={{
                height: '100%',
                minHeight: 0,
                display: 'flex',
                flexDirection: 'column',
                gap: '16px',
                maxWidth: '100%',
                margin: '0',
                width: '100%',
                overflow: 'hidden',
            }}
        >
            <header style={{ padding: '0 8px', display: 'flex', alignItems: 'center', gap: '16px', justifyContent: 'space-between' }}>
                {onMenuClick && (
                    <button
                        onClick={onMenuClick}
                        className="mobile-only-flex glass"
                        style={{
                            padding: '10px',
                            border: 'none',
                            color: 'var(--text-primary)',
                            borderRadius: '12px',
                            cursor: 'pointer',
                            alignItems: 'center',
                            justifyContent: 'center'
                        }}
                    >
                        <Menu size={20} />
                    </button>
                )}
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px', minWidth: 0, flex: 1 }}>
                    <h2 style={{ fontSize: isMobile ? '16px' : '18px', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                        <Sparkles size={20} className="gradient-text" style={{ fill: 'currentColor', flexShrink: 0 }} />
                        <span style={{ whiteSpace: 'nowrap' }}>{t('chat.title')}</span>
                        <span style={{ fontSize: '12px', fontWeight: 400, color: 'var(--text-muted)', marginLeft: '8px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{subtitle}</span>
                    </h2>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
                    <button
                        type="button"
                        onClick={() => setGuideOpen((value) => !value)}
                        aria-expanded={guideOpen}
                        style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px',
                            border: '1px solid var(--border-color)',
                            background: guideOpen ? 'rgba(99,102,241,0.14)' : 'rgba(255,255,255,0.03)',
                            color: 'var(--text-primary)',
                            borderRadius: '8px',
                            padding: '8px 10px',
                            fontSize: '12px',
                            cursor: 'pointer',
                            whiteSpace: 'nowrap',
                        }}
                        >
                        <Info size={14} />
                        {t('chat.capabilities.button')}
                    </button>
                    <button
                        type="button"
                        onClick={handleClearConversation}
                        aria-label={t('chat.clearConversation')}
                        title={t('chat.clearConversation')}
                        style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px',
                            border: '1px solid rgba(248, 113, 113, 0.28)',
                            background: 'rgba(248, 113, 113, 0.08)',
                            color: '#fecaca',
                            borderRadius: '8px',
                            padding: isMobile ? '8px' : '8px 10px',
                            fontSize: '12px',
                            cursor: 'pointer',
                            whiteSpace: 'nowrap',
                        }}
                    >
                        <Trash2 size={14} />
                        {!isMobile && <span>{t('chat.clearConversation')}</span>}
                    </button>
                </div>
            </header>
            {renderCapabilityGuide()}

            <div className="glass" style={{ flex: 1, minHeight: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column', position: 'relative' }}>
                {dragActive && (
                    <div
                        style={{
                            position: 'absolute',
                            inset: '12px',
                            border: '1px dashed var(--accent-primary)',
                            background: 'rgba(99,102,241,0.12)',
                            borderRadius: '12px',
                            zIndex: 5,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            color: 'var(--text-primary)',
                            fontSize: '13px',
                            pointerEvents: 'none',
                        }}
                    >
                        {t('chat.attachments.dropHint')}
                    </div>
                )}
                {messages.length === 0 && (
                    <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: '12px', opacity: 0.5 }}>
                        <Bot size={48} strokeWidth={1} />
                        <p style={{ fontSize: '14px' }}>{t('chat.empty')}</p>
                    </div>
                )}

                <div
                    ref={scrollRef}
                    onScroll={handleMessagesScroll}
                    style={{
                        flex: 1,
                        minHeight: 0,
                        overflowY: 'auto',
                        padding: chatMessagePadding,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: isMobile ? '16px' : '20px',
                        overscrollBehaviorY: 'contain',
                        WebkitOverflowScrolling: 'touch',
                    }}
                >
                    {messages.map((msg, i) => (
                        <motion.div
                            key={i}
                            initial={{ opacity: 0, y: 10 }}
                            animate={{ opacity: 1, y: 0 }}
                            style={{
                                display: 'flex',
                                gap: chatMessageGap,
                                flexDirection: msg.role === 'assistant' ? 'row' : 'row-reverse',
                                alignItems: 'flex-start'
                            }}
                        >
                            <div style={{
                                width: chatMessageAvatarSize,
                                height: chatMessageAvatarSize,
                                borderRadius: isMobile ? '7px' : '8px',
                                background: msg.role === 'assistant' ? 'var(--surface-color)' : 'var(--accent-primary)',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                flexShrink: 0,
                                border: '1px solid var(--border-color)'
                            }}>
                                {msg.role === 'assistant' ? (
                                    msg.isStreaming ? (
                                        <Loader2 size={16} className="animate-spin" />
                                    ) : (
                                        <Bot size={16} />
                                    )
                                ) : (
                                    <User size={isMobile ? 14 : 16} />
                                )}
                            </div>
                            <div
                                style={{
                                    flex: '0 1 auto',
                                    minWidth: 0,
                                    maxWidth: isMobile ? '100%' : '85%',
                                    width: 'fit-content',
                                    display: 'flex',
                                    flexDirection: 'column',
                                    gap: '8px',
                                    alignItems: msg.role === 'user' ? 'flex-end' : 'flex-start',
                                }}
                            >
                                <div
                                    className="markdown-content"
                                    style={{
                                        display: 'inline-block',
                                        width: 'fit-content',
                                        maxWidth: '100%',
                                        padding: chatMessageBubblePadding,
                                        borderRadius: isMobile ? '14px' : '16px',
                                        background: msg.role === 'assistant' ? 'rgba(255,255,255,0.02)' : 'rgba(99, 102, 241, 0.1)',
                                        border: '1px solid var(--border-color)',
                                        fontSize: '14px',
                                        lineHeight: 1.6,
                                        minWidth: 0,
                                    }}
                                >
                                    {msg.attachments && renderAttachments(msg.attachments)}
                                    {!msg.attachments && msg.image && (
                                        <div style={{ marginBottom: '12px', borderRadius: '8px', overflow: 'hidden', border: '1px solid var(--border-color)' }}>
                                            <img src={msg.image} alt={t('chat.attachments.userUploadAlt')} style={{ maxWidth: '100%', maxHeight: '300px', display: 'block' }} />
                                        </div>
                                    )}
                                    {msg.role === 'assistant' && !messageHasTimelineThinking(msg) && renderThinkingStream(msg, i)}
                                    {msg.role === 'assistant' && msg.toolTrace && msg.toolTrace.length > 0 && renderToolTrace(msg.toolTrace, i)}
                                    <GrowiMarkdownPreview content={msg.content} variant="dark" normalizeMathDelimiters />
                                    {msg.role === 'assistant' && renderPresentedFiles(msg.presentedFiles || [])}
                                    {msg.role === 'assistant' && msg.isStreaming && !messageHasTimelineActivity(msg) && (
                                        <div style={{ color: 'var(--text-muted)', fontSize: '14px', fontStyle: 'italic' }}>
                                            {msg.statusStage === 'queue_wait'
                                                ? t('chat.stageQueueWait', 'Waiting for the GPU queue...')
                                                : msg.statusStage === 'model_loading'
                                                    ? t('chat.stageModelLoading', 'Loading the model...')
                                                    : t('chat.thinking')}
                                        </div>
                                    )}
                                </div>

                                {renderUserMessageActions(msg, i)}
                                {renderMessageDetails(msg, i)}
                            </div>
                        </motion.div>
                    ))}
                </div>

                <div style={{ padding: chatMessagePadding, borderTop: '1px solid var(--border-color)', flexShrink: 0 }}>
                    <AnimatePresence>
                        {(attachments.length > 0 || attachmentNotice) && (
                            <motion.div
                                initial={{ opacity: 0, y: 8 }}
                                animate={{ opacity: 1, y: 0 }}
                                exit={{ opacity: 0, y: 8 }}
                            >
                                {renderAttachmentComposer()}
                            </motion.div>
                        )}
                    </AnimatePresence>

                    <div style={{ position: 'relative', display: 'flex', alignItems: 'flex-end', gap: '8px' }}>
                        <input
                            type="file"
                            ref={fileInputRef}
                            onChange={handleFileInput}
                            accept="image/*,text/*,.png,.jpg,.jpeg,.webp,.gif,.bmp,.tif,.tiff,.heic,.heif,.pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.odt,.ods,.odp,.rtf,.txt,.md,.json,.jsonl,.csv,.tsv,.yaml,.yml,.toml,.ini,.cfg,.conf,.log,.xml,.html,.css,.js,.jsx,.ts,.tsx,.py,.rs,.go,.java,.c,.cpp,.h,.hpp,.cs,.rb,.php,.sh,.sql,.diff,.patch,.tex,.svg"
                            multiple
                            style={{ display: 'none' }}
                        />
                        <button
                            onClick={() => fileInputRef.current?.click()}
                            style={{
                                padding: '12px',
                                background: 'rgba(255,255,255,0.03)',
                                border: '1px solid var(--border-color)',
                                borderRadius: '12px',
                                color: 'var(--text-muted)',
                                cursor: 'pointer',
                                transition: 'all 0.2s',
                                display: 'flex'
                            }}
                            onMouseOver={(e) => (e.currentTarget.style.color = 'var(--accent-primary)')}
                            onMouseOut={(e) => (e.currentTarget.style.color = 'var(--text-muted)')}
                        >
                            <Paperclip size={20} />
                        </button>
                        <textarea
                            className="glass-input chat-input"
                            ref={textareaRef}
                            value={input}
                            onChange={(e) => { setInput(e.target.value); notifyChatActivity(); }}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter' && !e.shiftKey) {
                                    e.preventDefault();
                                    if (!loading) handleSend();
                                }
                            }}
                            onPaste={handlePaste}
                            placeholder={attachments.some((attachment) => attachment.kind === 'image') ? t('chat.placeholderImage') : attachments.length > 0 ? t('chat.placeholderAttachment') : t('chat.placeholder')}
                            rows={1}
                            style={{
                                width: '100%',
                                padding: '12px 50px 12px 20px',
                                borderRadius: '12px',
                                fontSize: '14px',
                                transition: 'border-color 0.2s',
                                resize: 'none',
                                lineHeight: '1.5',
                                minHeight: '46px'
                            }}
                        />
                        <button
                            onClick={() => void handleSend()}
                            disabled={!loading && (!input.trim() && attachments.length === 0)}
                            aria-label={loading ? t('chat.stop') : t('chat.send')}
                            style={{
                                position: 'absolute',
                                right: '8px',
                                bottom: '8px',
                                background: loading ? '#dc2626' : 'var(--accent-primary)',
                                border: 'none',
                                borderRadius: '8px',
                                padding: '8px',
                                cursor: loading || input.trim() || attachments.length > 0 ? 'pointer' : 'not-allowed',
                                display: 'flex',
                                color: 'white',
                                opacity: !loading && (!input.trim() && attachments.length === 0) ? 0.5 : 1
                            }}
                        >
                            {loading ? <Square size={18} fill="currentColor" /> : <Send size={18} />}
                        </button>
                    </div>
                </div>
            </div>
            {previewTarget && (
                <FullPreviewOverlay
                    file={previewTarget.inode}
                    fileUuid={previewTarget.uuid}
                    filename={previewTarget.filename}
                    onClose={closePreview}
                />
            )}
        </div>
    );
};

export default ChatInterface;
