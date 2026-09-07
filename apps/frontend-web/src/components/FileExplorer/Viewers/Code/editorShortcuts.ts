import { useEffect, useState } from 'react';
import type { OnMount } from '@monaco-editor/react';

// `monaco-editor` is only a transitive dependency here, so the editor and API
// types are derived from the mount callback signature instead of imported.
export type MonacoStandaloneEditor = Parameters<OnMount>[0];
export type MonacoApi = Parameters<OnMount>[1];

const FONT_SIZE_STORAGE_KEY = 'rag.editor.fontSize';
const FONT_SIZE_EVENT = 'rag:editor-font-size';

export const EDITOR_FONT_SIZE_DEFAULT = 14;
export const EDITOR_FONT_SIZE_MIN = 8;
export const EDITOR_FONT_SIZE_MAX = 40;

const clampFontSize = (size: number) => Math.min(
    EDITOR_FONT_SIZE_MAX,
    Math.max(EDITOR_FONT_SIZE_MIN, Math.round(size))
);

export const readEditorFontSize = (): number => {
    try {
        const raw = window.localStorage.getItem(FONT_SIZE_STORAGE_KEY);
        const parsed = raw === null ? Number.NaN : Number(raw);
        return Number.isFinite(parsed) ? clampFontSize(parsed) : EDITOR_FONT_SIZE_DEFAULT;
    } catch {
        return EDITOR_FONT_SIZE_DEFAULT;
    }
};

export const setEditorFontSize = (next: number | ((current: number) => number)) => {
    const value = clampFontSize(typeof next === 'function' ? next(readEditorFontSize()) : next);
    try {
        window.localStorage.setItem(FONT_SIZE_STORAGE_KEY, String(value));
    } catch {
        // Private mode / blocked storage: the size still applies for this session.
    }
    window.dispatchEvent(new CustomEvent<number>(FONT_SIZE_EVENT, { detail: value }));
    return value;
};

// The font size is shared by every mounted editor, so instances stay in sync
// through a window event rather than through a React parent.
export const useEditorFontSize = () => {
    const [fontSize, setFontSize] = useState(readEditorFontSize);

    useEffect(() => {
        const handleChange = (event: Event) => {
            const detail = (event as CustomEvent<number>).detail;
            if (typeof detail === 'number') setFontSize(detail);
        };
        window.addEventListener(FONT_SIZE_EVENT, handleChange);
        return () => window.removeEventListener(FONT_SIZE_EVENT, handleChange);
    }, []);

    return fontSize;
};

const isAppleKeyboard = () => typeof navigator !== 'undefined'
    && /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);

/** `Ctrl+K V` -> `⌘K V` on Apple keyboards, left untouched elsewhere. */
export const formatShortcutKeys = (keys: string) => (isAppleKeyboard()
    ? keys.replace(/\bCtrl\b/g, '⌘').replace(/\bAlt\b/g, '⌥').replace(/\bShift\b/g, '⇧')
    : keys);

export interface EditorShortcutRow {
    keys: string;
    labelKey: string;
    fallback: string;
    /** Shortcuts this app adds on top of Monaco's defaults. */
    custom?: boolean;
}

export interface EditorShortcutGroup {
    titleKey: string;
    fallback: string;
    rows: EditorShortcutRow[];
}

// The reference list is the VS Code cheat sheet at
// https://qiita.com/TakahiRoyte/items/cdab6fca64da386a690b, trimmed to what a
// browser-hosted Monaco can actually do (no terminal / debugger / extensions,
// and no browser-reserved keys such as Ctrl+W / Ctrl+N / Ctrl+Tab).
export const EDITOR_SHORTCUT_GROUPS: EditorShortcutGroup[] = [
    {
        titleKey: 'editorShortcuts.groups.app',
        fallback: 'このエディタ',
        rows: [
            { keys: 'Ctrl+S', labelKey: 'editorShortcuts.keys.save', fallback: '保存' },
            { keys: 'Ctrl+K V', labelKey: 'editorShortcuts.keys.togglePreview', fallback: 'プレビュー表示の切り替え', custom: true },
            { keys: 'Ctrl+K Ctrl+V', labelKey: 'editorShortcuts.keys.toggleSplit', fallback: '分割表示の切り替え', custom: true },
            { keys: 'Ctrl+Shift+=', labelKey: 'editorShortcuts.keys.fontZoomIn', fallback: 'フォントを拡大', custom: true },
            { keys: 'Ctrl+Shift+-', labelKey: 'editorShortcuts.keys.fontZoomOut', fallback: 'フォントを縮小', custom: true },
            { keys: 'Ctrl+Shift+0', labelKey: 'editorShortcuts.keys.fontZoomReset', fallback: 'フォントサイズを既定に戻す', custom: true },
            { keys: 'Ctrl+K M', labelKey: 'editorShortcuts.keys.changeLanguage', fallback: '言語モードの変更', custom: true },
            { keys: 'Ctrl+K Ctrl+S', labelKey: 'editorShortcuts.keys.shortcutHelp', fallback: 'ショートカット一覧を表示', custom: true },
            { keys: 'Ctrl+L', labelKey: 'editorShortcuts.keys.aiChat', fallback: 'AIチャットの開閉（VS Codeの行選択ではありません）' },
            { keys: 'Esc', labelKey: 'editorShortcuts.keys.closePreview', fallback: 'プレビューを閉じる' },
        ],
    },
    {
        titleKey: 'editorShortcuts.groups.basic',
        fallback: '基本操作',
        rows: [
            { keys: 'Ctrl+X', labelKey: 'editorShortcuts.keys.cutLine', fallback: '行の切り取り（未選択時）' },
            { keys: 'Ctrl+C', labelKey: 'editorShortcuts.keys.copyLine', fallback: '行のコピー（未選択時）' },
            { keys: 'Alt+↑ / Alt+↓', labelKey: 'editorShortcuts.keys.moveLine', fallback: 'カーソル行を上下に移動' },
            { keys: 'Shift+Alt+↑ / ↓', labelKey: 'editorShortcuts.keys.copyLineUpDown', fallback: 'カーソル行を上下にコピー' },
            { keys: 'Ctrl+Shift+K', labelKey: 'editorShortcuts.keys.deleteLine', fallback: 'カーソル行を削除' },
            { keys: 'Ctrl+Enter', labelKey: 'editorShortcuts.keys.insertLineAfter', fallback: '下に行を追加' },
            { keys: 'Ctrl+Shift+Enter', labelKey: 'editorShortcuts.keys.insertLineBefore', fallback: '上に行を追加' },
            { keys: 'Ctrl+] / Ctrl+[', labelKey: 'editorShortcuts.keys.indent', fallback: 'インデントの追加 / 削除' },
            { keys: 'Ctrl+Shift+\\', labelKey: 'editorShortcuts.keys.jumpToBracket', fallback: '対応する括弧に移動' },
            { keys: 'Home / End', labelKey: 'editorShortcuts.keys.lineEdges', fallback: '行の先頭 / 末尾に移動' },
            { keys: 'Ctrl+Home / Ctrl+End', labelKey: 'editorShortcuts.keys.fileEdges', fallback: 'ファイルの先頭 / 末尾に移動' },
            { keys: 'Ctrl+↑ / Ctrl+↓', labelKey: 'editorShortcuts.keys.scrollLine', fallback: '1行ずつスクロール' },
            { keys: 'Alt+PgUp / Alt+PgDn', labelKey: 'editorShortcuts.keys.scrollPage', fallback: '1画面ずつスクロール' },
            { keys: 'Ctrl+Z / Ctrl+Y', labelKey: 'editorShortcuts.keys.undoRedo', fallback: '元に戻す / やり直し' },
        ],
    },
    {
        titleKey: 'editorShortcuts.groups.search',
        fallback: '検索と置換',
        rows: [
            { keys: 'Ctrl+F', labelKey: 'editorShortcuts.keys.find', fallback: '検索' },
            { keys: 'Ctrl+H', labelKey: 'editorShortcuts.keys.replace', fallback: '置換' },
            { keys: 'F3 / Shift+F3', labelKey: 'editorShortcuts.keys.findNextPrev', fallback: '次 / 前を検索' },
            { keys: 'Alt+C / Alt+R / Alt+W', labelKey: 'editorShortcuts.keys.findToggles', fallback: '大文字小文字 / 正規表現 / 単語一致の切り替え' },
            { keys: 'Ctrl+D', labelKey: 'editorShortcuts.keys.addSelectionToNextMatch', fallback: '次の一致を選択に追加' },
            { keys: 'Ctrl+K Ctrl+D', labelKey: 'editorShortcuts.keys.moveSelectionToNextMatch', fallback: '次の一致に選択を移動' },
            { keys: 'Ctrl+Shift+L', labelKey: 'editorShortcuts.keys.selectHighlights', fallback: '一致するすべてを選択' },
            { keys: 'Ctrl+F2', labelKey: 'editorShortcuts.keys.changeAll', fallback: '同じ単語をすべて選択' },
        ],
    },
    {
        titleKey: 'editorShortcuts.groups.multiCursor',
        fallback: 'マルチカーソルと選択',
        rows: [
            { keys: 'Alt+Click', labelKey: 'editorShortcuts.keys.insertCursor', fallback: 'カーソルを追加' },
            { keys: 'Ctrl+Alt+↑ / ↓', labelKey: 'editorShortcuts.keys.insertCursorUpDown', fallback: '上 / 下にカーソルを追加' },
            { keys: 'Ctrl+U', labelKey: 'editorShortcuts.keys.cursorUndo', fallback: 'カーソル操作を元に戻す' },
            { keys: 'Shift+Alt+→ / ←', labelKey: 'editorShortcuts.keys.smartSelect', fallback: '選択範囲を広げる / 縮める' },
            { keys: 'Shift+Alt+Drag', labelKey: 'editorShortcuts.keys.columnSelect', fallback: '矩形選択' },
            { keys: 'Ctrl+Shift+Alt+↑↓←→', labelKey: 'editorShortcuts.keys.columnSelectKeys', fallback: 'キーボードで矩形選択' },
        ],
    },
    {
        titleKey: 'editorShortcuts.groups.language',
        fallback: 'コード編集',
        rows: [
            { keys: 'Ctrl+Space', labelKey: 'editorShortcuts.keys.triggerSuggest', fallback: 'サジェストを表示' },
            { keys: 'Ctrl+Shift+Space', labelKey: 'editorShortcuts.keys.parameterHints', fallback: 'パラメーターヒントを表示' },
            { keys: 'Shift+Alt+F', labelKey: 'editorShortcuts.keys.format', fallback: 'コードをフォーマット' },
            { keys: 'Ctrl+/', labelKey: 'editorShortcuts.keys.commentLine', fallback: '行コメントの切り替え' },
            { keys: 'Shift+Alt+A', labelKey: 'editorShortcuts.keys.blockComment', fallback: 'ブロックコメントの切り替え' },
            { keys: 'F12 / Alt+F12', labelKey: 'editorShortcuts.keys.goToDefinition', fallback: '定義へ移動 / 定義をプレビュー' },
            { keys: 'Shift+F12', labelKey: 'editorShortcuts.keys.references', fallback: '参照を表示' },
            { keys: 'F2', labelKey: 'editorShortcuts.keys.rename', fallback: 'シンボル名の変更' },
            { keys: 'Ctrl+.', labelKey: 'editorShortcuts.keys.quickFix', fallback: 'クイックフィックス' },
            { keys: 'Ctrl+K Ctrl+X', labelKey: 'editorShortcuts.keys.trimWhitespace', fallback: '行末の空白を削除' },
            { keys: 'Ctrl+Shift+[ / ]', labelKey: 'editorShortcuts.keys.fold', fallback: '折りたたみ / 展開' },
            { keys: 'Ctrl+K Ctrl+0 / Ctrl+K Ctrl+J', labelKey: 'editorShortcuts.keys.foldAll', fallback: 'すべて折りたたみ / 展開' },
        ],
    },
    {
        titleKey: 'editorShortcuts.groups.navigation',
        fallback: '移動',
        rows: [
            { keys: 'Ctrl+G', labelKey: 'editorShortcuts.keys.gotoLine', fallback: '指定行に移動' },
            { keys: 'Ctrl+Shift+O', labelKey: 'editorShortcuts.keys.gotoSymbol', fallback: '指定シンボルに移動' },
            { keys: 'F8 / Shift+F8', labelKey: 'editorShortcuts.keys.marker', fallback: '次 / 前のエラーと警告に移動' },
            { keys: 'F1', labelKey: 'editorShortcuts.keys.commandPalette', fallback: 'コマンドパレットを表示' },
            { keys: 'Ctrl+M', labelKey: 'editorShortcuts.keys.tabFocusMode', fallback: 'Tabキーのフォーカス移動を切り替え' },
        ],
    },
];

export interface EditorShortcutHandlers {
    /** No-ops for files that have no preview pane. */
    togglePreview: () => void;
    toggleSplit: () => void;
    openShortcutHelp: () => void;
    openLanguagePicker: () => void;
}

export interface EditorShortcutActionLabels {
    togglePreview: string;
    toggleSplit: string;
    fontZoomIn: string;
    fontZoomOut: string;
    fontZoomReset: string;
    changeLanguage: string;
    shortcutHelp: string;
}

/**
 * Registers the VS Code style bindings Monaco does not ship with. Everything
 * else in `EDITOR_SHORTCUT_GROUPS` is a Monaco default and needs no wiring.
 *
 * The zoom bindings only work because `BrowserZoomGuard` (App.tsx) merely
 * calls `preventDefault()` on the browser zoom keys: the event still reaches
 * Monaco's keybinding service.
 */
export const registerEditorShortcuts = (
    editor: MonacoStandaloneEditor,
    monaco: MonacoApi,
    handlers: EditorShortcutHandlers,
    labels: EditorShortcutActionLabels
): (() => void) => {
    const { KeyMod, KeyCode } = monaco;
    const ctrlK = KeyMod.CtrlCmd | KeyCode.KeyK;
    const zoomMod = KeyMod.CtrlCmd | KeyMod.Shift;

    const definitions: { id: string; label: string; keybindings: number[]; run: () => void }[] = [
        {
            id: 'rag.editor.togglePreview',
            label: labels.togglePreview,
            keybindings: [KeyMod.chord(ctrlK, KeyCode.KeyV)],
            run: () => handlers.togglePreview(),
        },
        {
            id: 'rag.editor.toggleSplit',
            label: labels.toggleSplit,
            keybindings: [KeyMod.chord(ctrlK, KeyMod.CtrlCmd | KeyCode.KeyV)],
            run: () => handlers.toggleSplit(),
        },
        {
            id: 'rag.editor.fontZoomIn',
            label: labels.fontZoomIn,
            keybindings: [zoomMod | KeyCode.Equal, zoomMod | KeyCode.NumpadAdd],
            run: () => { setEditorFontSize((current) => current + 1); },
        },
        {
            id: 'rag.editor.fontZoomOut',
            label: labels.fontZoomOut,
            keybindings: [zoomMod | KeyCode.Minus, zoomMod | KeyCode.NumpadSubtract],
            run: () => { setEditorFontSize((current) => current - 1); },
        },
        {
            id: 'rag.editor.fontZoomReset',
            label: labels.fontZoomReset,
            keybindings: [zoomMod | KeyCode.Digit0, zoomMod | KeyCode.Numpad0],
            run: () => { setEditorFontSize(EDITOR_FONT_SIZE_DEFAULT); },
        },
        {
            id: 'rag.editor.changeLanguageMode',
            label: labels.changeLanguage,
            keybindings: [KeyMod.chord(ctrlK, KeyCode.KeyM)],
            run: () => handlers.openLanguagePicker(),
        },
        {
            id: 'rag.editor.showShortcuts',
            label: labels.shortcutHelp,
            keybindings: [KeyMod.chord(ctrlK, KeyMod.CtrlCmd | KeyCode.KeyS)],
            run: () => handlers.openShortcutHelp(),
        },
    ];

    const disposables = definitions.map((definition) => editor.addAction({
        id: definition.id,
        label: definition.label,
        keybindings: definition.keybindings,
        run: definition.run,
    }));

    return () => disposables.forEach((disposable) => disposable.dispose());
};
