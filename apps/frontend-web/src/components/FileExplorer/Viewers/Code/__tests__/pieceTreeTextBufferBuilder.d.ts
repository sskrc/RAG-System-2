// Monaco ships no types for its internal modules. Only what
// editorTextNormalization.test.ts uses.
declare module 'monaco-editor/esm/vs/editor/common/model/pieceTreeTextBuffer/pieceTreeTextBufferBuilder.js' {
    interface TextBuffer {
        getLinesContent(): string[];
        getEOL(): string;
        getBOM(): string;
    }
    export class PieceTreeTextBufferBuilder {
        acceptChunk(chunk: string): void;
        finish(normalizeEOL?: boolean): { create(defaultEOL: number): { textBuffer: TextBuffer } };
    }
}
