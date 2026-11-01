import React from 'react';
import yaml from 'js-yaml';
import { hasKind } from '@rag-system/ui-kit/utils/fileExtensions';
import {
    isDwiFile, isModelFile, isOsuFile, isShaderFile, isTraceFile, isUIFile, isUnityFile, isVectorFile, isVolumeFile,
} from '@rag-system/ui-kit/utils/fileUtils';
import { looksLikeCsv } from './csvDetection';
import type { StructureFormat } from './StructurePreview';

/** What a preview beside the editor is given: the text as it stands, edits included. */
export interface EditorPreviewProps {
    value: string;
    filename: string;
    fileUuid?: string;
    shareToken?: string;
    fileSizeBytes?: number;
    /** Resolves the document's relative references against the file's folder. */
    resolveAssetUrl: (requested: string) => string;
}

export interface EditorPreviewInput {
    filename: string;
    /** The last extension, lowercased. */
    extension: string;
    value: string;
    /** The editor's language for the text (`plaintext` when nothing claims it). */
    language: string;
    fileUuid?: string;
}

/** One row of the table: which text it previews, and with what. */
export interface EditorPreview {
    id: string;
    test: (input: EditorPreviewInput) => boolean;
    component: React.ComponentType<EditorPreviewProps>;
    /** The document runs as a page of its own (HTML, TSX): the tab says "plate mode". */
    runs?: boolean;
}

const lazy = (load: () => Promise<{ default: React.ComponentType<EditorPreviewProps> }>) => React.lazy(load);
const byExtension = (...extensions: string[]) => ({ extension }: EditorPreviewInput) => extensions.includes(extension);

const structure = (format: StructureFormat) => lazy(() => import('./StructurePreview').then((m) => ({
    default: (props: EditorPreviewProps) => <m.default {...props} format={format} />,
})));
const diagram = (kind: 'mermaid' | 'plantuml') => lazy(() => import('./PaperMarkdownPreview').then((m) => ({
    default: (props: EditorPreviewProps) => <m.default {...props} diagram={kind} />,
})));

// Content tests for text whose name says nothing (a JSON answer saved as .txt).
const looksLikeJson = (value: string) => {
    const trimmed = value.trim();
    if (!((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']')))) return false;
    try { JSON.parse(trimmed); return true; } catch { return false; }
};
const looksLikeXml = (value: string) => {
    const trimmed = value.trim();
    if (!(trimmed.startsWith('<') && (trimmed.toLowerCase().startsWith('<?xml') || trimmed.endsWith('>')))) return false;
    try {
        return new DOMParser().parseFromString(trimmed, 'text/xml').getElementsByTagName('parsererror').length === 0;
    } catch {
        return false;
    }
};
const looksLikeYaml = (value: string) => {
    if (!value.includes(': ') || value.trim().startsWith('{') || value.trim().startsWith('<')) return false;
    try {
        const doc = yaml.load(value);
        return typeof doc === 'object' && doc !== null;
    } catch {
        return false;
    }
};
const looksLikeUnity = (value: string) => {
    const trimmed = value.trim();
    return trimmed.startsWith('%YAML') || trimmed.includes('--- !u!') || /!u!\d+\s+&\d+/.test(trimmed);
};

/**
 * The previews beside the text editor, first match wins
 * (architecture-review-editor-previews-2026-10-18.md). Rows that go by the
 * name come first, then those that look at the text, then a CSV by its
 * records for plain text nothing else claims (PA-269: a comma on the first
 * line used to be enough). They used to be 30 flags and a chain of ternaries
 * inside TextEditor, every preview loaded with the editor.
 */
const EDITOR_PREVIEWS: readonly EditorPreview[] = [
    // Not `.mhtml`: MIME parts, not a page, and its own viewer in the registry.
    { id: 'html', test: byExtension('html', 'htm'), component: lazy(() => import('./HtmlPreviewPane')), runs: true },
    { id: 'markdown', test: byExtension('md', 'markdown', 'mdown', 'mkd', 'mkdn'), component: lazy(() => import('./PaperMarkdownPreview')) },
    { id: 'tsx', test: byExtension('tsx', 'jsx'), component: lazy(() => import('./TsxPreviewFrame')), runs: true },
    { id: 'latex', test: byExtension('tex'), component: lazy(() => import('./LatexPreview')) },
    { id: 'diff', test: byExtension('diff', 'patch'), component: lazy(() => import('./DiffPreview')) },
    { id: 'subtitle', test: ({ filename }) => hasKind(filename, 'subtitle'), component: lazy(() => import('./SubtitlePreview')) },
    { id: 'jsonl', test: byExtension('jsonl', 'ndjson'), component: lazy(() => import('./JsonlPreview')) },
    { id: 'graphviz', test: byExtension('dot', 'gv'), component: lazy(() => import('./GraphvizPreview')) },
    { id: 'asciidoc', test: byExtension('adoc', 'asciidoc'), component: lazy(() => import('./AsciidocPreview')) },
    { id: 'mermaid', test: byExtension('mmd'), component: diagram('mermaid') },
    { id: 'plantuml', test: byExtension('puml', 'plantuml', 'pu'), component: diagram('plantuml') },
    { id: 'csv', test: byExtension('csv'), component: lazy(() => import('./CsvPreviewTable')) },
    { id: 'shader', test: ({ filename }) => isShaderFile(filename), component: lazy(() => import('../Specialized/UnityShaderGraphView')) },
    { id: 'vector', test: ({ filename }) => isVectorFile(filename), component: lazy(() => import('../Specialized/VectorPlotPreview')) },
    { id: 'volume', test: ({ filename }) => isVolumeFile(filename), component: lazy(() => import('../Specialized/VolumePreview')) },
    { id: 'ui', test: ({ filename }) => isUIFile(filename), component: lazy(() => import('../Specialized/UITreePreview')) },
    { id: 'trace', test: ({ filename }) => isTraceFile(filename), component: lazy(() => import('../Specialized/TraceFlowPreview')) },
    { id: 'dwi', test: ({ filename }) => isDwiFile(filename), component: lazy(() => import('../Specialized/DwiPreview')) },
    { id: 'osu', test: ({ filename }) => isOsuFile(filename), component: lazy(() => import('../Specialized/OsuPreview')) },
    {
        id: 'unity',
        test: ({ filename, value }) => isUnityFile(filename) || looksLikeUnity(value),
        component: lazy(() => import('../Specialized/UnityStructureView')),
    },
    {
        // A model's text form (a .pbtxt, a .prototxt): the graph, drawn by Netron.
        id: 'model',
        test: ({ filename, fileUuid }) => isModelFile(filename) && Boolean(fileUuid),
        component: lazy(() => import('../Specialized/NetronPreview').then((m) => ({
            default: ({ fileUuid, filename, fileSizeBytes, shareToken }: EditorPreviewProps) => (
                <m.default fileUuid={fileUuid ?? ''} filename={filename} fileSizeBytes={fileSizeBytes} shareToken={shareToken} />
            ),
        }))),
    },
    { id: 'json5', test: byExtension('json5'), component: structure('json5') },
    { id: 'json', test: ({ extension, value }) => extension === 'json' || extension === 'mcmeta' || looksLikeJson(value), component: structure('json') },
    { id: 'toml', test: byExtension('toml'), component: structure('toml') },
    { id: 'ini', test: byExtension('ini', 'htaccess', 'config'), component: structure('ini') },
    { id: 'toon', test: byExtension('toon'), component: structure('toon') },
    { id: 'list', test: byExtension('list'), component: structure('list') },
    { id: 'yaml', test: ({ extension, value }) => extension === 'yml' || extension === 'yaml' || looksLikeYaml(value), component: structure('yaml') },
    { id: 'xml', test: ({ extension, value }) => ['xml', 'user', 'xsd', 'xms'].includes(extension) || looksLikeXml(value), component: structure('xml') },
    {
        id: 'csv-content',
        test: ({ language, value }) => language === 'plaintext' && looksLikeCsv(value),
        component: lazy(() => import('./CsvPreviewTable')),
    },
];

/** The preview for this text, or null for the editor alone. */
export const pickEditorPreview = (input: EditorPreviewInput): EditorPreview | null =>
    EDITOR_PREVIEWS.find((preview) => preview.test(input)) ?? null;
