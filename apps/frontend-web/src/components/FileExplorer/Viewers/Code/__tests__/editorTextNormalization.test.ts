import { describe, expect, it } from 'vitest';
// Monaco's own buffer builder: what `model.setValue` / `createModel` run on a
// file's text. Imported from the ESM build so the test holds the version the
// app ships, not a copy of the rule.
import { PieceTreeTextBufferBuilder } from 'monaco-editor/esm/vs/editor/common/model/pieceTreeTextBuffer/pieceTreeTextBufferBuilder.js';
import cases from './editorTextNormalization.json';

/** `DefaultEndOfLine.LF` (monaco's model.ts); what an editor model defaults to. */
const DEFAULT_EOL_LF = 1;

const monacoBuffer = (raw: string) => {
    const builder = new PieceTreeTextBufferBuilder();
    builder.acceptChunk(raw);
    const { textBuffer } = builder.finish(true).create(DEFAULT_EOL_LF);
    return {
        text: textBuffer.getLinesContent().join(textBuffer.getEOL()),
        bom: textBuffer.getBOM() !== '',
    };
};

// PA-186: the collaborative Y.Text is built on the server with the rule in
// editor_collab.rs (`EditorText::from_file`), which reads the same cases. If
// Monaco ever changes how it builds its buffer, this fails before the offsets
// drift apart in someone's saved file.
describe('the server normalizes a file the way Monaco builds its buffer', () => {
    it.each(cases)('$name', ({ raw, text, bom }) => {
        expect(monacoBuffer(raw)).toEqual({ text, bom });
    });
});
