import React, { useCallback, useEffect, useRef, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Editor, { type OnMount } from '@monaco-editor/react';
import LatexPreview from './LatexPreview';
import DiffPreview from './DiffPreview';
import CollaborativeMonacoEditor, { type TextChangeMeta } from './CollaborativeMonacoEditor';
import EditorShortcutHelp from './EditorShortcutHelp';
import EditorLanguagePicker from './EditorLanguagePicker';
import {
    registerEditorShortcuts,
    useEditorFontSize,
    type EditorShortcutHandlers,
    type MonacoApi,
} from './editorShortcuts';
import { Eye, Code, Play, ChevronRight, ChevronDown, Columns2 } from 'lucide-react';
import { transform } from 'sucrase';
import * as TOML from 'smol-toml';
import yaml from 'js-yaml';
import JSON5 from 'json5';
import UnityStructureView from '../Specialized/UnityStructureView';
import UnityShaderGraphView from '../Specialized/UnityShaderGraphView';
import VectorPlotPreview from '../Specialized/VectorPlotPreview';
import VolumePreview from '../Specialized/VolumePreview';
import CadPreview from '../Specialized/CadPreview';
import UITreePreview from '../Specialized/UITreePreview';
import TraceFlowPreview from '../Specialized/TraceFlowPreview';
import DwiPreview from '../Specialized/DwiPreview';
import OsuPreview from '../Specialized/OsuPreview';
import { isUnityFile, isShaderFile, isVectorFile, isVolumeFile, isCadFile, isUIFile, isTraceFile, isDwiFile, isOsuFile, isModelFile } from '../../../../utils/fileUtils';
import NetronPreview from '../Specialized/NetronPreview';
import ViewModeTabs from '../Common/ViewModeTabs';
import GrowiMarkdownPreview from '../../../Markdown/GrowiMarkdownPreview';
import SubtitlePreview from './SubtitlePreview';
import JsonlPreview from './JsonlPreview';
import GraphvizPreview from './GraphvizPreview';
import AsciidocPreview from './AsciidocPreview';
import { TSX_PREVIEW_RUNTIME } from './tsxPreviewRuntime';
import { below } from '../../../../theme/breakpoints';

const MARKDOWN_EXTENSIONS = new Set(['md', 'markdown', 'mdown', 'mkd', 'mkdn']);

type StructuredData = null | string | number | boolean | StructuredData[] | { [key: string]: StructuredData };
type StructuredRecord = Record<string, StructuredData>;
type TextEditorViewMode = 'edit' | 'preview' | 'split';

interface TextEditorProps {
    value: string;
    onChange: (val: string, meta?: TextChangeMeta) => void;
    filename: string;
    fileUuid?: string;
    fileSizeBytes?: number;
    readOnly?: boolean;
    shareToken?: string;
    shareSubPath?: string;
    onPeerCountChange?: (count: number) => void;
}

const TextEditor: React.FC<TextEditorProps> = ({ value, onChange, filename, fileUuid, fileSizeBytes, readOnly, shareToken, shareSubPath, onPeerCountChange }) => {
    const { t } = useTranslation();
    const splitContainerRef = useRef<HTMLDivElement | null>(null);
    const extension = useMemo(() => filename.split('.').pop()?.toLowerCase() || '', [filename]);
    const fontSize = useEditorFontSize();
    const editorOptions = useMemo(() => ({
        readOnly,
        fontSize,
        minimap: { enabled: true },
        scrollBeyondLastLine: false,
        smoothScrolling: false,
        automaticLayout: true,
        fontFamily: 'var(--font-mono)',
        padding: { top: 16, bottom: 16 },
        fixedOverflowWidgets: true,
        scrollbar: {
            vertical: 'hidden' as const,
            horizontal: 'hidden' as const,
            useShadows: false,
            alwaysConsumeMouseWheel: true,
            verticalScrollbarSize: 0,
            horizontalScrollbarSize: 0,
            ignoreHorizontalScrollbarInContentHeight: true,
        },
    }), [readOnly, fontSize]);
    const viewModeKey = fileUuid || filename;
    const [viewModeState, setViewModeState] = useState<{ key: string; mode: TextEditorViewMode }>(() => ({
        key: viewModeKey,
        mode: 'edit',
    }));
    const viewMode = viewModeState.key === viewModeKey ? viewModeState.mode : 'edit';
    const [splitRatio, setSplitRatio] = useState(50);
    const setViewMode = (mode: TextEditorViewMode) => setViewModeState({ key: viewModeKey, mode });

    const [monacoApi, setMonacoApi] = useState<MonacoApi | null>(null);
    const [isShortcutHelpOpen, setIsShortcutHelpOpen] = useState(false);
    const [isLanguagePickerOpen, setIsLanguagePickerOpen] = useState(false);
    // Ctrl+K M only applies to the file it was invoked on, like the view mode.
    const [languageOverride, setLanguageOverride] = useState<{ key: string; language: string } | null>(null);
    const language = useMemo(() => {
        const langMap: Record<string, string> = {
            'js': 'javascript',
            'ts': 'typescript',
            'tsx': 'typescript',
            'jsx': 'javascript',
            'rs': 'rust',
            'py': 'python',
            'rb': 'ruby',
            'md': 'markdown',
            'markdown': 'markdown',
            'mdown': 'markdown',
            'mkd': 'markdown',
            'mkdn': 'markdown',
            'json': 'json',
            'html': 'html',
            'htm': 'html',
            'mhtml': 'html',
            'css': 'css',
            'yml': 'yaml',
            'yaml': 'yaml',
            'toml': 'toml',
            'sh': 'shell',
            'sql': 'sql',
            'cpp': 'cpp',
            'cc': 'cpp',
            'c': 'c',
            'go': 'go',
            'ino': 'cpp',
            'php': 'php',
            'xml': 'xml',
            'xsd': 'xml',
            'bat': 'bat',
            'cmd': 'bat',
            'vbs': 'vb',
            'ini': 'ini',
            'htaccess': 'ini',
            'config': 'ini',
            'user': 'xml',
            'ps1': 'powershell',
            'kt': 'kotlin',
            'cs': 'csharp',
            'java': 'java',
            'vb': 'vb',
            'asm': 'nasm',
            'diff': 'diff',
            'patch': 'diff',
            'tex': 'latex',
            'json5': 'json',
            'eps': 'postscript',
            'toon': 'plaintext',
            'list': 'plaintext',
            'jsonl': 'plaintext',
            'ndjson': 'plaintext',
            'dot': 'plaintext',
            'gv': 'plaintext',
            'adoc': 'plaintext',
            'asciidoc': 'plaintext',
            'srt': 'plaintext',
            'vtt': 'plaintext',
            'ass': 'plaintext',
            'ssa': 'plaintext',
            'lrc': 'plaintext',
            'mmd': 'plaintext',
            'puml': 'plaintext',
            'plantuml': 'plaintext',
            'pu': 'plaintext'
        };

        const lang = langMap[extension];
        if (lang) return lang;

        // Fallback to content-based detection
        const trimmed = value.trim();
        if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
            try { JSON.parse(trimmed); return 'json'; } catch { /* not JSON */ }
        }
        if (trimmed.startsWith('<') && (trimmed.endsWith('>') || trimmed.includes('>'))) {
            if (trimmed.toLowerCase().startsWith('<?xml') || (trimmed.startsWith('<') && trimmed.endsWith('>'))) {
                return 'xml';
            }
        }
        if (trimmed.includes(': ') && !trimmed.startsWith('{')) {
            try { yaml.load(trimmed); if (typeof yaml.load(trimmed) === 'object') return 'yaml'; } catch { /* not YAML */ }
        }

        return 'plaintext';
    }, [extension, value]);

    const isHtml = ['html', 'htm', 'mhtml'].includes(extension);
    const isMarkdown = MARKDOWN_EXTENSIONS.has(extension);
    const isTsx = ['tsx', 'jsx'].includes(extension);
    const isSubtitle = ['srt', 'vtt', 'ass', 'ssa', 'lrc'].includes(extension);
    const isJsonl = ['jsonl', 'ndjson'].includes(extension);
    const isDot = ['dot', 'gv'].includes(extension);
    const isAdoc = ['adoc', 'asciidoc'].includes(extension);
    const isMermaid = extension === 'mmd';
    const isPlantUml = ['puml', 'plantuml', 'pu'].includes(extension);
    const isCsv = extension === 'csv' || (!isSubtitle && !isJsonl && !isDot && !isAdoc && value.includes(',') && value.split('\n')[0].includes(',') && !value.trim().startsWith('{'));
    const isLatex = extension === 'tex';
    const isDiffLike = extension === 'diff' || extension === 'patch';

    const detectedJson = useMemo(() => {
        if (isLatex || isDiffLike) return false;
        if (extension === 'json' || extension === 'mcmeta') return true;
        const trimmed = value.trim();
        if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
            try { JSON.parse(trimmed); return true; } catch { /* not JSON */ }
        }
        return false;
    }, [extension, value, isLatex, isDiffLike]);

    const detectedXml = useMemo(() => {
        if (isLatex || isDiffLike) return false;
        if (['xml', 'user', 'xsd', 'xms'].includes(extension)) return true;
        const trimmed = value.trim();
        if (trimmed.startsWith('<') && (trimmed.toLowerCase().startsWith('<?xml') || trimmed.endsWith('>'))) {
            try {
                const parser = new DOMParser();
                const xmlDoc = parser.parseFromString(trimmed, 'text/xml');
                return xmlDoc.getElementsByTagName('parsererror').length === 0;
            } catch { /* not XML */ }
        }
        return false;
    }, [extension, value, isLatex, isDiffLike]);

    const detectedYaml = useMemo(() => {
        if (isLatex || isDiffLike) return false;
        if (['yml', 'yaml'].includes(extension)) return true;
        if (value.includes(': ') && !value.trim().startsWith('{') && !value.trim().startsWith('<')) {
            try {
                const doc = yaml.load(value);
                return typeof doc === 'object' && doc !== null;
            } catch { /* not YAML */ }
        }
        return false;
    }, [extension, value, isLatex, isDiffLike]);

    const detectedUnity = useMemo(() => {
        if (isLatex || isDiffLike) return false;
        if (isUnityFile(filename) && !isShaderFile(filename)) return true;
        const trimmed = value.trim();
        // Unity headers: %YAML, !u!, or standard separators
        if (trimmed.startsWith('%YAML') || trimmed.includes('--- !u!') || trimmed.match(/!u!\d+\s+&\d+/)) {
            return true;
        }
        return false;
    }, [filename, value, isLatex, isDiffLike]);

    const isJson = detectedJson;
    const isXml = detectedXml;
    const isToml = extension === 'toml';
    const isIni = ['ini', 'htaccess', 'config'].includes(extension);
    const isToon = extension === 'toon';
    const isList = extension === 'list';
    const isYaml = detectedYaml;
    const isJson5 = extension === 'json5';
    const isUnity = detectedUnity;
    const isShader = isShaderFile(filename);
    const isVector = isVectorFile(filename);
    const isVolume = isVolumeFile(filename);
    const isCad = isCadFile(filename);
    const isUI = isUIFile(filename);
    const isTrace = isTraceFile(filename);
    const isDwi = isDwiFile(filename);
    const isOsu = isOsuFile(filename);
    const isModel = isModelFile(filename);
    const hasPreview = isHtml || isMarkdown || isTsx || isLatex || isJson5 || isDiffLike || isSubtitle || isJsonl || isDot || isAdoc || isMermaid || isPlantUml || isCsv || isJson || isXml || isToml || isIni || isToon || isList || isYaml || isUnity || isShader || isVector || isVolume || isCad || isUI || isTrace || isDwi || isOsu || isModel;
    const useCollaborativeEditor = Boolean(fileUuid && !readOnly);

    // Monaco actions are registered once per mount, so the toggles read the
    // current view state through a ref instead of a captured closure.
    const viewStateRef = useRef({ key: viewModeKey, mode: viewMode, hasPreview });
    useEffect(() => {
        viewStateRef.current = { key: viewModeKey, mode: viewMode, hasPreview };
    }, [hasPreview, viewMode, viewModeKey]);

    const toggleViewMode = useCallback((target: Exclude<TextEditorViewMode, 'edit'>) => {
        const { key, mode, hasPreview: previewAvailable } = viewStateRef.current;
        if (!previewAvailable) return;
        setViewModeState({ key, mode: mode === target ? 'edit' : target });
    }, []);

    const shortcutHandlers = useMemo<EditorShortcutHandlers>(() => ({
        togglePreview: () => toggleViewMode('preview'),
        toggleSplit: () => toggleViewMode('split'),
        openShortcutHelp: () => setIsShortcutHelpOpen(true),
        openLanguagePicker: () => setIsLanguagePickerOpen(true),
    }), [toggleViewMode]);

    const shortcutLabels = useMemo(() => ({
        togglePreview: t('editorShortcuts.keys.togglePreview', 'プレビュー表示の切り替え'),
        toggleSplit: t('editorShortcuts.keys.toggleSplit', '分割表示の切り替え'),
        fontZoomIn: t('editorShortcuts.keys.fontZoomIn', 'フォントを拡大'),
        fontZoomOut: t('editorShortcuts.keys.fontZoomOut', 'フォントを縮小'),
        fontZoomReset: t('editorShortcuts.keys.fontZoomReset', 'フォントサイズを既定に戻す'),
        changeLanguage: t('editorShortcuts.keys.changeLanguage', '言語モードの変更'),
        shortcutHelp: t('editorShortcuts.keys.shortcutHelp', 'ショートカット一覧を表示'),
    }), [t]);

    const disposeShortcutsRef = useRef<(() => void) | null>(null);
    const handleEditorMount = useCallback<OnMount>((editor, monaco) => {
        setMonacoApi(monaco);
        disposeShortcutsRef.current?.();
        disposeShortcutsRef.current = registerEditorShortcuts(editor, monaco, shortcutHandlers, shortcutLabels);
    }, [shortcutHandlers, shortcutLabels]);

    useEffect(() => () => {
        disposeShortcutsRef.current?.();
        disposeShortcutsRef.current = null;
    }, []);

    const runtimeErrorMessage = t(
        'preview.textEditor.tsxRuntimeUnavailable',
        'プレビュー用のランタイム (React) を読み込めませんでした。ページを再読み込みしても直らない場合は管理者に連絡してください。'
    );

    const tsxPreviewContent = useMemo(() => {
        if (!isTsx) return '';
        try {
            const compiled = transform(value, {
                transforms: ['typescript', 'jsx'],
                jsxPragma: 'React.createElement',
                jsxFragmentPragma: 'React.Fragment',
            }).code;

            return `
<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8" />
    <style>
        body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; background: #fff; }
        #root { padding: 20px; }
        .preview-runtime-error { color: #b45309; background: #fffbeb; border: 1px solid #fcd34d; border-radius: 8px; padding: 16px; line-height: 1.6; }
    </style>
    <script type="importmap">
    {
        "imports": {
            "react": "${TSX_PREVIEW_RUNTIME.react}",
            "react-dom/client": "${TSX_PREVIEW_RUNTIME['react-dom/client']}",
            "lucide-react": "${TSX_PREVIEW_RUNTIME['lucide-react']}"
        }
    }
    </script>
</head>
<body>
    <div id="root"></div>
    <script>
        // A module script whose imports fail to resolve reports nothing to the
        // page, so an unreachable preview runtime just looks like an empty
        // preview. Say so instead. The module below clears this the moment it
        // starts running.
        window.__runtimeTimer = setTimeout(function () {
            document.getElementById('root').innerHTML =
                '<div class="preview-runtime-error">' + ${JSON.stringify(runtimeErrorMessage)} + '</div>';
        }, 8000);
    </script>
    <script type="module">
        import React from 'react';
        import ReactDOM from 'react-dom/client';
        import * as Lucide from 'lucide-react';

        // Import declarations are hoisted, so reaching this line already means
        // the runtime resolved.
        clearTimeout(window.__runtimeTimer);
        window.React = React;
        window.Lucide = Lucide;

        try {
            // Define a fake exports object to catch simple commonjs exports from sucrase if any
            const exports = {};
            
            ${compiled}

            // Heuristic to find the component to render
            // 1. Check exports.default
            // 2. Check a variable named App
            const Component = exports.default || (typeof App !== 'undefined' ? App : null);
            
            if (Component) {
                const root = ReactDOM.createRoot(document.getElementById('root'));
                root.render(React.createElement(Component));
            } else {
                document.getElementById('root').innerHTML = '<div style="color:#666;text-align:center;margin-top:50px;">Component not found. Please export default or define an "App" component.</div>';
            }
        } catch (e) {
            document.getElementById('root').innerHTML = '<pre style="color:red;padding:20px;background:#fff5f5;border:1px solid #ffc1c1;border-radius:8px;">' + e.stack + '</pre>';
        }
    </script>
</body>
</html>
            `;
        } catch (e: unknown) {
            const message = e instanceof Error ? e.message : String(e);
            return `<html><body><pre style="color:red">${message}</pre></body></html>`;
        }
    }, [value, isTsx, runtimeErrorMessage]);

    const csvData = useMemo(() => {
        if (!isCsv) return [];
        const lines = value.split(/\r?\n/).filter(line => line.trim() !== '');
        return lines.map(line => {
            const matches = line.match(/(".*?"|[^",\t]+|(?<=,|^)(?=,|$))/g);
            return matches ? matches.map(m => m.replace(/^"|"$/g, '')) : [];
        });
    }, [value, isCsv]);

    const jsonData = useMemo(() => {
        if (isJson || isJson5) {
            try {
                if (isJson5) return JSON5.parse(value);
                return JSON.parse(value);
            } catch {
                return null;
            }
        }
        if (isToml) {
            try {
                return TOML.parse(value);
            } catch {
                return null;
            }
        }
        if (isIni) {
            try {
                const lines = value.split(/\r?\n/);
                const result: StructuredRecord = {};
                let currentSection: StructuredRecord = result;

                for (const line of lines) {
                    const trimmed = line.trim();
                    if (!trimmed || trimmed.startsWith(';') || trimmed.startsWith('#')) continue;

                    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
                        const sectionName = trimmed.substring(1, trimmed.length - 1);
                        const section: StructuredRecord = {};
                        result[sectionName] = section;
                        currentSection = section;
                    } else {
                        const [key, ...vals] = trimmed.split('=');
                        if (key) {
                            currentSection[key.trim()] = vals.join('=').trim();
                        }
                    }
                }
                return result;
            } catch {
                return null;
            }
        }
        if (isToon) {
            try {
                const lines = value.split(/\r?\n/);
                const result: StructuredRecord = {};
                for (const line of lines) {
                    const trimmed = line.trim();
                    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) continue;
                    const parts = trimmed.split(':');
                    if (parts.length >= 2) {
                        result[parts[0].trim()] = parts.slice(1).join(':').trim();
                    }
                }
                return result;
            } catch {
                return null;
            }
        }
        if (isList) {
            return value.split(/\r?\n/).map(l => l.trim()).filter(l => l !== '');
        }
        if (isYaml) {
            try {
                return yaml.load(value);
            } catch {
                return null;
            }
        }
        return null;
    }, [value, isJson, isJson5, isToml, isIni, isToon, isList, isYaml]);

    const xmlData = useMemo(() => {
        if (!isXml) return null;
        try {
            const parser = new DOMParser();
            const xmlDoc = parser.parseFromString(value, 'text/xml');
            if (xmlDoc.getElementsByTagName('parsererror').length > 0) return null;

            const parseNode = (node: Node): StructuredData => {
                if (node.nodeType === 3) return node.nodeValue?.trim() || null;
                if (node.nodeType !== 1) return null;

                const el = node as Element;
                const obj: StructuredRecord = {};

                if (el.attributes.length > 0) {
                    for (let i = 0; i < el.attributes.length; i++) {
                        const attr = el.attributes[i];
                        obj[`@${attr.name}`] = attr.value;
                    }
                }

                let textContent = '';
                let hasElements = false;
                for (let i = 0; i < el.childNodes.length; i++) {
                    const child = el.childNodes[i];
                    if (child.nodeType === 1) {
                        hasElements = true;
                        const name = child.nodeName;
                        const parsed = parseNode(child);
                        if (obj[name]) {
                            const existing = obj[name];
                            obj[name] = Array.isArray(existing) ? [...existing, parsed] : [existing, parsed];
                        } else {
                            obj[name] = parsed;
                        }
                    } else if (child.nodeType === 3) {
                        textContent += child.nodeValue?.trim() || '';
                    }
                }

                if (!hasElements && Object.keys(obj).length === 0) return textContent || '';
                if (textContent) obj['#text'] = textContent;
                return obj;
            };

            return { [xmlDoc.documentElement.nodeName]: parseNode(xmlDoc.documentElement) };
        } catch {
            return null;
        }
    }, [value, isXml]);

    const structuredData = useMemo(() => {
        if (isJson || isJson5 || isToml || isIni || isToon || isList || isYaml) return jsonData;
        if (isXml) return xmlData;
        return null;
    }, [isJson, isJson5, isToml, isIni, isToon, isList, isXml, isYaml, jsonData, xmlData]);

    const effectiveLanguage = languageOverride?.key === viewModeKey ? languageOverride.language : language;

    const editorNode = useCollaborativeEditor && fileUuid ? (
        <CollaborativeMonacoEditor
            key={fileUuid}
            value={value}
            onChange={onChange}
            fileUuid={fileUuid}
            language={effectiveLanguage}
            readOnly={readOnly}
            fontSize={fontSize}
            onMount={handleEditorMount}
            onPeerCountChange={onPeerCountChange}
        />
    ) : (
        <Editor
            height="100%"
            language={effectiveLanguage}
            theme="vs-dark"
            value={value}
            onMount={handleEditorMount}
            onChange={(val: string | undefined) => onChange(val || '', { source: 'local' })}
            options={editorOptions}
        />
    );

    const previewLabel = isHtml || isTsx ? t('preview.plateMode') : t('preview.preview');
    const previewTabLabel = t('preview.plate', 'Plate');
    const previewIcon = isHtml || isTsx ? <Play size={14} /> : <Eye size={14} />;

    const startSplitResize = (event: React.PointerEvent<HTMLDivElement>) => {
        const container = splitContainerRef.current;
        if (!container) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);

        const pointerId = event.pointerId;
        const updateRatio = (clientX: number, clientY: number) => {
            const rect = container.getBoundingClientRect();
            const isStacked = window.matchMedia(below('WIDE')).matches;
            const rawRatio = isStacked
                ? ((clientY - rect.top) / rect.height) * 100
                : ((clientX - rect.left) / rect.width) * 100;
            setSplitRatio(Math.min(80, Math.max(20, rawRatio)));
        };

        const handleMove = (moveEvent: PointerEvent) => {
            if (moveEvent.pointerId !== pointerId) return;
            updateRatio(moveEvent.clientX, moveEvent.clientY);
        };
        const handleUp = (upEvent: PointerEvent) => {
            if (upEvent.pointerId !== pointerId) return;
            window.removeEventListener('pointermove', handleMove);
            window.removeEventListener('pointerup', handleUp);
            window.removeEventListener('pointercancel', handleUp);
        };

        updateRatio(event.clientX, event.clientY);
        window.addEventListener('pointermove', handleMove);
        window.addEventListener('pointerup', handleUp);
        window.addEventListener('pointercancel', handleUp);
    };

    const nudgeSplitRatio = (delta: number) => {
        setSplitRatio((current) => Math.min(80, Math.max(20, current + delta)));
    };

    const previewNode = isHtml ? (
        <iframe
            title={t('preview.htmlPreview', { defaultValue: 'HTML Preview' })}
            // Preview untrusted HTML in an opaque-origin sandbox: scripts may run
            // for fidelity, but without `allow-same-origin` they cannot touch the
            // app's cookies/localStorage or make authenticated same-origin requests.
            sandbox="allow-scripts allow-popups"
            srcDoc={value}
            style={{ width: '100%', height: '100%', border: 'none', background: '#fff' }}
        />
    ) : isMarkdown ? (
        <div style={{
            height: '100%',
            overflowY: 'auto',
            padding: 'clamp(16px, 4vw, 32px)',
            background: '#fff',
            color: '#333',
            lineHeight: 'var(--leading-normal)'
        }}>
            <div style={{ maxWidth: '800px', margin: '0 auto' }}>
                <GrowiMarkdownPreview content={value} variant="light" />
            </div>
        </div>
    ) : isTsx ? (
        <iframe
            title={t('preview.tsxPreview', { defaultValue: 'TSX Preview' })}
            sandbox="allow-scripts allow-popups"
            srcDoc={tsxPreviewContent}
            style={{ width: '100%', height: '100%', border: 'none', background: '#fff' }}
        />
    ) : isLatex ? (
        <LatexPreview value={value} />
    ) : isDiffLike ? (
        <DiffPreview value={value} />
    ) : isSubtitle ? (
        <SubtitlePreview value={value} filename={filename} />
    ) : isJsonl ? (
        <JsonlPreview value={value} />
    ) : isDot ? (
        <GraphvizPreview value={value} />
    ) : isAdoc ? (
        <AsciidocPreview value={value} />
    ) : (isMermaid || isPlantUml) ? (
        // Standalone diagram sources reuse the markdown pipeline's mermaid /
        // PlantUML fence renderers by wrapping the file in a code fence.
        <div style={{ height: '100%', overflowY: 'auto', padding: 'clamp(16px, 4vw, 32px)', background: '#fff', color: '#333' }}>
            <div style={{ maxWidth: '900px', margin: '0 auto' }}>
                <GrowiMarkdownPreview
                    content={'```' + (isMermaid ? 'mermaid' : 'plantuml') + '\n' + value.replace(/```/g, '') + '\n```'}
                    variant="light"
                />
            </div>
        </div>
    ) : isCsv ? (
        <div style={{ height: '100%', overflow: 'auto', background: '#fff', padding: 'var(--space-6)' }}>
            <table style={{ borderCollapse: 'collapse', minWidth: '100%', fontSize: 'var(--text-3)', color: '#333' }}>
                <tbody>
                    {csvData.map((row, i) => (
                        <tr key={i} style={{ borderBottom: '1px solid #eee' }}>
                            {row.map((cell, j) => (
                                <td key={j} style={{ padding: 'var(--space-4) var(--space-5)', border: '1px solid #ddd', minWidth: '100px', whiteSpace: 'nowrap' }}>
                                    {cell}
                                </td>
                            ))}
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    ) : isShader ? (
        <UnityShaderGraphView value={value} filename={filename} />
    ) : isVector ? (
        <VectorPlotPreview value={value} filename={filename} />
    ) : isVolume ? (
        <VolumePreview value={value} filename={filename} />
    ) : isCad ? (
        <CadPreview value={value} filename={filename} />
    ) : isUI ? (
        <UITreePreview value={value} filename={filename} />
    ) : isTrace ? (
        <TraceFlowPreview value={value} filename={filename} />
    ) : isDwi ? (
        <DwiPreview value={value} filename={filename} />
    ) : isOsu ? (
        <OsuPreview value={value} filename={filename} />
    ) : isUnity ? (
        <UnityStructureView value={value} filename={filename} />
    ) : isModel && fileUuid ? (
        <NetronPreview
            fileUuid={fileUuid}
            filename={filename}
            fileSizeBytes={fileSizeBytes}
            shareToken={shareToken}
            shareSubPath={shareSubPath}
        />
    ) : structuredData !== null && structuredData !== undefined ? (
        <div style={{ height: '100%', overflowY: 'auto', background: '#252526', color: '#ccc', padding: 'var(--space-6)', fontFamily: 'var(--font-mono)', fontSize: 'var(--text-3)' }}>
            <JsonNode data={structuredData} label="root" isRoot={true} />
        </div>
    ) : (
        <div style={{ color: '#f44', padding: 'var(--space-7)' }}>{t('preview.invalidDataStructure', { defaultValue: 'Invalid data structure' })}</div>
    );

    // The editor pane stays mounted in every view mode (edit / preview /
    // split) — switching modes only changes CSS. This keeps the Monaco
    // instance, collaborative binding, undo history and cursor alive.
    return (
        <div className="text-editor-viewer">
            {hasPreview ? (
                <>
                    <div className="text-editor-layout-toolbar">
                        <ViewModeTabs
                            active={viewMode}
                            onChange={setViewMode}
                            items={[
                                { key: 'edit', label: <><Code size={14} />{t('preview.edit')}</> },
                                { key: 'preview', label: <>{previewIcon}{previewTabLabel}</> },
                                { key: 'split', label: <><Columns2 size={14} />{t('preview.splitView')}</> },
                            ]}
                        />
                    </div>
                    <div
                        ref={splitContainerRef}
                        className="text-editor-content"
                        data-mode={viewMode}
                        style={{ '--text-editor-source-size': `${splitRatio}%` } as React.CSSProperties}
                    >
                        <section
                            className="text-editor-pane text-editor-pane--source"
                            aria-label={t('preview.edit')}
                            aria-hidden={viewMode === 'preview'}
                        >
                            {viewMode === 'split' && (
                                <div className="text-editor-pane-header">
                                    <Code size={14} />
                                    <span>{t('preview.edit')}</span>
                                </div>
                            )}
                            <div className="text-editor-pane-body">
                                {editorNode}
                            </div>
                        </section>
                        {viewMode === 'split' && (
                            <div
                                className="text-editor-split-resizer"
                                role="separator"
                                aria-label={t('preview.resizeSplit', 'Resize split')}
                                aria-valuemin={20}
                                aria-valuemax={80}
                                aria-valuenow={Math.round(splitRatio)}
                                tabIndex={0}
                                onPointerDown={startSplitResize}
                                onKeyDown={(event) => {
                                    if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
                                        event.preventDefault();
                                        nudgeSplitRatio(-5);
                                    } else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
                                        event.preventDefault();
                                        nudgeSplitRatio(5);
                                    } else if (event.key === 'Home') {
                                        event.preventDefault();
                                        setSplitRatio(20);
                                    } else if (event.key === 'End') {
                                        event.preventDefault();
                                        setSplitRatio(80);
                                    }
                                }}
                            />
                        )}
                        {viewMode !== 'edit' && (
                            <section className="text-editor-pane text-editor-pane--preview" aria-label={previewLabel}>
                                {viewMode === 'split' && (
                                    <div className="text-editor-pane-header">
                                        {previewIcon}
                                        <span>{previewLabel}</span>
                                    </div>
                                )}
                                <div className="text-editor-pane-body">
                                    {previewNode}
                                </div>
                            </section>
                        )}
                    </div>
                </>
            ) : (
                <div className="text-editor-single-content">
                    {editorNode}
                </div>
            )}
            <EditorShortcutHelp
                isOpen={isShortcutHelpOpen}
                onClose={() => setIsShortcutHelpOpen(false)}
            />
            {isLanguagePickerOpen && (
                <EditorLanguagePicker
                    monaco={monacoApi}
                    currentLanguage={effectiveLanguage}
                    onSelect={(languageId) => {
                        setLanguageOverride({ key: viewModeKey, language: languageId });
                        setIsLanguagePickerOpen(false);
                    }}
                    onClose={() => setIsLanguagePickerOpen(false)}
                />
            )}
        </div>
    );
};

const JsonNode: React.FC<{ data: StructuredData | unknown, label: string, isRoot?: boolean }> = ({ data, label, isRoot }) => {
    const [expanded, setExpanded] = useState(isRoot || false);
    const isObject = data !== null && typeof data === 'object';
    const isArray = Array.isArray(data);

    if (!isObject) {
        return (
            <div style={{ display: 'flex', gap: 'var(--space-4)', paddingLeft: 'var(--space-6)', margin: 'var(--space-1) 0' }}>
                <span style={{ color: '#9cdcfe' }}>{label}:</span>
                <span style={{ color: typeof data === 'string' ? '#ce9178' : '#b5cea8' }}>
                    {typeof data === 'string' ? `"${data}"` : String(data)}
                </span>
            </div>
        );
    }

    return (
        <div style={{ margin: 'var(--space-1) 0' }}>
            <div
                onClick={() => setExpanded(!expanded)}
                style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', cursor: 'pointer', color: '#569cd6' }}
            >
                {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                <span style={{ color: '#9cdcfe' }}>{label}:</span>
                <span style={{ color: '#888', fontSize: 'var(--text-2)' }}>
                    {isArray ? `Array(${data.length})` : 'Object'}
                </span>
            </div>
            {expanded && (
                <div style={{ borderLeft: '1px solid #444', marginLeft: 'var(--space-3)', paddingLeft: 'var(--space-4)' }}>
                    {Object.entries(data as Record<string, unknown>).map(([key, val]) => (
                        <JsonNode key={key} label={key} data={val} />
                    ))}
                </div>
            )}
        </div>
    );
};

export default TextEditor;
