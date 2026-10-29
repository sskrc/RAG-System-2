import React, { useCallback, useEffect, useRef, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Editor, { type OnMount } from '@monaco-editor/react';
// Before any <Editor> (this one and CollaborativeMonacoEditor): Monaco from this build, not a CDN.
import '../../../../lib/monacoLoader';
import CollaborativeMonacoEditor, { type TextChangeMeta } from './CollaborativeMonacoEditor';
import EditorShortcutHelp from './EditorShortcutHelp';
import EditorLanguagePicker from './EditorLanguagePicker';
import {
    registerEditorShortcuts,
    useEditorFontSize,
    type EditorShortcutHandlers,
    type MonacoApi,
} from './editorShortcuts';
import { Eye, Code, Play, Columns2 } from 'lucide-react';
import yaml from 'js-yaml';
import ViewModeTabs from '../Common/ViewModeTabs';
import { MONACO_THEME } from '../Common/viewerPalette';
import { createAssetResolver } from '../Common/siblings';
import { schemeOfTheme, useTheme } from '../../../../theme';
import StatusPane from '../../../common/StatusPane';
import { below } from '../../../../theme/breakpoints';
import { pickEditorPreview } from './editorPreviews';

type TextEditorViewMode = 'edit' | 'preview' | 'split';

interface TextEditorProps {
    value: string;
    onChange: (val: string, meta?: TextChangeMeta) => void;
    filename: string;
    fileUuid?: string;
    /**
     * The file whose folder the document's relative references are resolved
     * against, for text that is not a file of its own (the inside of a .gz:
     * `fileUuid` stays unset, because it makes this an editable, collaborative
     * file). Without either, no reference resolves (siblings.ts). Only the
     * Markdown preview uses it: an HTML document is not embedded with the
     * files beside it (inlineHtmlAssets), which a `.html.gz` never was.
     */
    assetBaseFileUuid?: string;
    fileSizeBytes?: number;
    readOnly?: boolean;
    shareToken?: string;
    onPeerCountChange?: (count: number) => void;
}

const TextEditor: React.FC<TextEditorProps> = ({ value, onChange, filename, fileUuid, assetBaseFileUuid, fileSizeBytes, readOnly, shareToken, onPeerCountChange }) => {
    const { t } = useTranslation();
    // Monaco resolves its palette in JS and cannot see a custom property, so it
    // is told which side of the theme it is on rather than reading a token.
    const { theme } = useTheme();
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
            // ABC notation: its `V: Vocal` lines would send every edit through the YAML guess below.
            'abc': 'plaintext',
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

    // `images/a.png` in a markdown file, `logo.png` in an HTML one: a reference
    // relative to the file being previewed, which the app's own route is not a
    // base for (viewer-relative-asset-resolution-2026-09-21.md).
    const assetBaseUuid = fileUuid ?? assetBaseFileUuid;
    const resolveAssetUrl = useMemo(
        () => createAssetResolver({ baseFileUuid: assetBaseUuid, shareToken }),
        [assetBaseUuid, shareToken]
    );

    // The preview beside the editor, from the table (editorPreviews.tsx):
    // the text as it stands, edits included.
    const preview = useMemo(
        () => pickEditorPreview({ filename, extension, value, language, fileUuid }),
        [filename, extension, value, language, fileUuid]
    );
    const hasPreview = preview !== null;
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
        togglePreview: t('editorShortcuts.keys.togglePreview'),
        toggleSplit: t('editorShortcuts.keys.toggleSplit'),
        fontZoomIn: t('editorShortcuts.keys.fontZoomIn'),
        fontZoomOut: t('editorShortcuts.keys.fontZoomOut'),
        fontZoomReset: t('editorShortcuts.keys.fontZoomReset'),
        changeLanguage: t('editorShortcuts.keys.changeLanguage'),
        shortcutHelp: t('editorShortcuts.keys.shortcutHelp'),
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
            theme={MONACO_THEME[schemeOfTheme(theme)]}
            value={value}
            onMount={handleEditorMount}
            onChange={(val: string | undefined) => onChange(val || '', { source: 'local' })}
            options={editorOptions}
        />
    );

    const previewLabel = preview?.runs ? t('preview.plateMode') : t('preview.preview');
    const previewTabLabel = t('preview.plate');
    const previewIcon = preview?.runs ? <Play size={14} /> : <Eye size={14} />;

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

    const PreviewComponent = preview?.component;
    // Mounted only while the preview is on screen (not in the edit view).
    const previewNode = PreviewComponent ? (
        <React.Suspense fallback={<StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>}>
            <PreviewComponent
                value={value}
                filename={filename}
                fileUuid={fileUuid}
                shareToken={shareToken}
                fileSizeBytes={fileSizeBytes}
                resolveAssetUrl={resolveAssetUrl}
            />
        </React.Suspense>
    ) : null;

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
                                aria-label={t('preview.resizeSplit')}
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

export default TextEditor;
