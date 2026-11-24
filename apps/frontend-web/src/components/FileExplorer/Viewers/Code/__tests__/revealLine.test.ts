import { describe, expect, it, vi } from 'vitest';
import { revealLineWhenThere } from '../revealLine';

/** An editor whose text has `lines` lines, and whose content can change. */
const fakeEditor = (lines: number) => {
    let count = lines;
    const listeners = new Set<() => void>();
    const editor = {
        getModel: () => ({ getLineCount: () => count, getLineMaxColumn: (line: number) => line + 10 }),
        revealLineInCenter: vi.fn(),
        setSelection: vi.fn(),
        onDidChangeModelContent: (listener: () => void) => {
            listeners.add(listener);
            return { dispose: () => listeners.delete(listener) };
        },
    };
    const grow = (to: number) => {
        count = to;
        for (const listener of [...listeners]) listener();
    };
    return { editor, grow, listening: () => listeners.size };
};

describe('revealLineWhenThere', () => {
    it('shows and selects the line at once when the text has it', () => {
        const { editor, listening } = fakeEditor(100);
        revealLineWhenThere(editor as never, 40);
        expect(editor.revealLineInCenter).toHaveBeenCalledWith(40);
        expect(editor.setSelection).toHaveBeenCalledWith({ startLineNumber: 40, startColumn: 1, endLineNumber: 40, endColumn: 50 });
        expect(listening()).toBe(0);
    });

    it('waits for the text that has the line (a collaborative document fills in), once', () => {
        const { editor, grow, listening } = fakeEditor(1);
        revealLineWhenThere(editor as never, 40);
        expect(editor.revealLineInCenter).not.toHaveBeenCalled();
        grow(20);
        expect(editor.revealLineInCenter).not.toHaveBeenCalled();
        grow(60);
        expect(editor.revealLineInCenter).toHaveBeenCalledTimes(1);
        expect(listening()).toBe(0);
        grow(80);
        expect(editor.revealLineInCenter).toHaveBeenCalledTimes(1);
    });

    it('stops waiting when told, and takes no line that is not one', () => {
        const { editor, grow, listening } = fakeEditor(1);
        const stop = revealLineWhenThere(editor as never, 40);
        stop();
        grow(60);
        expect(editor.revealLineInCenter).not.toHaveBeenCalled();
        for (const line of [0, -2, 1.5]) revealLineWhenThere(editor as never, line);
        expect(listening()).toBe(0);
    });
});
