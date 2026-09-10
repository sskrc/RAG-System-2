import type { ChatAttachment } from './chatTypes';

/**
 * Turning a dropped or pasted file into something the chat can send.
 *
 * Which extensions count as text, image or document; the size ceilings that
 * keep a paste from blowing past the request limit; base64 encoding; and the
 * heuristic that decides whether bytes that claim to be text really are.
 *
 * Pure: no React, no network — and the size limits in particular are worth
 * pinning down in a test rather than discovering at upload time.
 */

export const TEXT_ATTACHMENT_EXTENSIONS = new Set([
    'txt', 'md', 'markdown', 'json', 'jsonl', 'csv', 'tsv', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf',
    'log', 'xml', 'html', 'htm', 'css', 'js', 'jsx', 'ts', 'tsx', 'py', 'rs', 'go', 'java', 'c', 'cc',
    'cpp', 'h', 'hpp', 'cs', 'rb', 'php', 'sh', 'bash', 'zsh', 'fish', 'ps1', 'bat', 'cmd', 'sql',
    'diff', 'patch', 'tex', 'svg'
]);
export const IMAGE_ATTACHMENT_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'heic', 'heif']);
export const DOCUMENT_ATTACHMENT_EXTENSIONS = new Set(['pdf', 'doc', 'docx', 'ppt', 'pptx', 'xls', 'xlsx', 'odt', 'ods', 'odp', 'rtf']);
export const MIME_BY_EXTENSION: Record<string, string> = {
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

export const MAX_TEXT_ATTACHMENT_BYTES = 512 * 1024;
export const MAX_TOTAL_TEXT_ATTACHMENT_BYTES = 1024 * 1024;
export const MAX_BINARY_ATTACHMENT_BYTES = 12 * 1024 * 1024;
export const MAX_TOTAL_BINARY_ATTACHMENT_BYTES = 24 * 1024 * 1024;
export const MAX_IMAGE_ATTACHMENTS = 4;
// History persistence caps sized for IndexedDB (browser-local, never on the
// wire). A single attachment data URL stays well below this thanks to the
// upload caps above; the whole-history cap sheds oldest messages first.
export const MAX_PERSISTED_ATTACHMENT_DATA_URL_CHARS = 20 * 1024 * 1024;
export const MAX_PERSISTED_HISTORY_CHARS = 64 * 1024 * 1024;

export const formatBytes = (bytes: number) => {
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

export const fileExtension = (name: string) => {
    const part = name.split('.').pop();
    return part && part !== name ? part.toLowerCase() : '';
};

export const mimeForFile = (file: File, ext = fileExtension(file.name)) => file.type || MIME_BY_EXTENSION[ext] || 'application/octet-stream';

export const safeRandomId = () => {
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

export const attachmentIdForFile = (file: File) => `${file.name}-${file.size}-${file.lastModified}-${safeRandomId()}`;

export const revokeAttachmentPreviewUrl = (previewUrl?: string) => {
    if (!previewUrl || !previewUrl.startsWith('blob:')) return;
    try {
        URL.revokeObjectURL(previewUrl);
    } catch {
        // Ignore invalid or already-revoked blob URLs.
    }
};

export const arrayBufferToBase64 = (buffer: ArrayBuffer) => {
    const bytes = new Uint8Array(buffer);
    const chunkSize = 0x8000;
    let binary = '';
    for (let index = 0; index < bytes.length; index += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
    }
    return btoa(binary);
};

export const looksLikeText = (text: string) => {
    if (text.includes('\u0000')) return false;
    const sample = text.slice(0, 4096);
    if (!sample) return true;
    const suspicious = [...sample].filter((ch) => {
        const code = ch.charCodeAt(0);
        return code < 9 || (code > 13 && code < 32);
    }).length;
    return suspicious / sample.length < 0.02;
};

export const readAsDataUrlWithFileReader = (file: File) => new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Failed to read file'));
    reader.readAsDataURL(file);
});

export const readAsDataUrl = async (file: File, mime: string) => {
    try {
        const value = await readAsDataUrlWithFileReader(file);
        if (value.startsWith('data:')) return value;
    } catch {
        // Fall through to arrayBuffer; some OS-provided screenshot files fail FileReader sporadically.
    }
    const buffer = await file.arrayBuffer();
    return `data:${mime || 'application/octet-stream'};base64,${arrayBufferToBase64(buffer)}`;
};

export const restoreAttachmentForEditing = (attachment: ChatAttachment): ChatAttachment | null => {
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
