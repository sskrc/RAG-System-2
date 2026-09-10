

/**
 * The shapes the chat passes around: a message and everything hanging off it
 * (attachments, sources, presented files, tool traces).
 *
 * Extracted from `AIChat.tsx` (3,519 lines) so the attachment, persistence
 * and merge helpers could move out too without importing back from the
 * component.
 */

export interface ChatAttachment {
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

export type ChatAttachmentPayload =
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

export interface PresentedFileItem {
    path: string;
    filename: string;
    uuid?: string;
    kind?: string;
    size?: number;
    note?: string;
    mime?: string;
    is_dir?: boolean;
}

export interface Message {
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

export type ChatHistoryEntry = {
    role: 'user' | 'assistant' | 'system';
    content: string;
};

export interface SourceItem {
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

export interface ToolTraceItem {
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

export interface SearchImageItem {
    title?: string;
    image_url: string;
    thumbnail_url: string;
    page_url?: string;
    engine?: string;
    category?: string;
}
