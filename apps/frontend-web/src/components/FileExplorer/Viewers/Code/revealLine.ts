import type { OnMount } from '@monaco-editor/react';

type MountedEditor = Parameters<OnMount>[0];

/**
 * Show `line` (1-based) in the middle of the editor and select it, once the
 * editor's text has that line: at once, or when the text that has it comes (a
 * collaborative document fills in after the editor is mounted). Returns what
 * stops the waiting. Used to open a file where an answer's source is
 * (chat-answer-sources-2026-11-24.md).
 */
export const revealLineWhenThere = (editor: Pick<MountedEditor, 'getModel' | 'revealLineInCenter' | 'setSelection' | 'onDidChangeModelContent'>, line: number): (() => void) => {
    const reveal = (): boolean => {
        const model = editor.getModel();
        if (!model || model.getLineCount() < line) return false;
        editor.revealLineInCenter(line);
        editor.setSelection({ startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: model.getLineMaxColumn(line) });
        return true;
    };
    if (!Number.isInteger(line) || line < 1 || reveal()) return () => {};
    const listener = editor.onDidChangeModelContent(() => {
        if (reveal()) listener.dispose();
    });
    return () => listener.dispose();
};
