import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * Every `<iframe>` either carries a `sandbox` attribute or says, on the line
 * above it, why it cannot (`// no-sandbox: ...` or `{/* no-sandbox: ... *\/}`).
 *
 * An earlier audit found 11 unsandboxed frames; the ones that
 * stay unsandboxed do so for a measured reason (Chrome will not instantiate
 * its PDF viewer in a sandboxed frame; Collabora and scratch-gui are editors
 * that need the full frame). The reason must sit next to the element so the
 * next audit reads it there instead of re-deriving it.
 *
 * Elements are found with the TypeScript parser, not a regex, for the same
 * reason styleConventions.test.ts does it: `<` in ordinary code is not a tag.
 */

const srcDir = fileURLToPath(new URL('../../../..', import.meta.url));

const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === '__tests__' ? [] : walk(path);
        return entry.name.endsWith('.tsx') ? [path] : [];
    });

type Frame = { file: string; line: number; sandboxed: boolean; justified: boolean };

const collectFrames = (): Frame[] => {
    const frames: Frame[] = [];
    for (const path of walk(srcDir)) {
        const text = readFileSync(path, 'utf8');
        if (!text.includes('<iframe')) continue;
        const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
        const lines = text.split('\n');
        const visit = (node: ts.Node) => {
            if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText(sf) === 'iframe') {
                const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
                const sandboxed = node.attributes.properties.some(
                    (p) => ts.isJsxAttribute(p) && p.name.getText(sf) === 'sandbox',
                );
                const justified = line > 0 && /no-sandbox:/.test(lines[line - 1]);
                frames.push({ file: path.slice(srcDir.length), line: line + 1, sandboxed, justified });
            }
            ts.forEachChild(node, visit);
        };
        visit(sf);
    }
    return frames;
};

const frames = collectFrames();

describe('iframe sandboxing', () => {
    it('finds the frames (parser health)', () => {
        expect(frames.length).toBeGreaterThan(10);
    });

    it('sandboxes every iframe or justifies the exception on the line above', () => {
        const unjustified = frames
            .filter((f) => !f.sandboxed && !f.justified)
            .map((f) => `${f.file}:${f.line}`);
        expect(unjustified).toEqual([]);
    });

    it('keeps the list of justified exceptions deliberate', () => {
        // Adding a frame here is a decision, not a default: the PDF viewer
        // cannot be sandboxed in Chrome, the editors (Scratch, WebVensim) need the full frame,
        // and the chat's browser is the app's own page on the app's origin.
        const justified = [...new Set(frames.filter((f) => !f.sandboxed && f.justified).map((f) => f.file))].sort();
        expect(justified).toEqual([
            'chat/BrowserPanel.tsx',
            'components/FileExplorer/Viewers/Image/EmbeddedImagePreview.tsx',
            'components/FileExplorer/Viewers/Specialized/AiPdfPreview.tsx',
            'components/FileExplorer/Viewers/Specialized/DocumentPreview.tsx',
            'components/FileExplorer/Viewers/Specialized/PdfPreview.tsx',
            'components/FileExplorer/Viewers/Specialized/ScratchPreview.tsx',
            'components/FileExplorer/Viewers/Specialized/VensimPreview.tsx',
        ]);
    });

    it('does not both sandbox and justify the same frame', () => {
        expect(frames.filter((f) => f.sandboxed && f.justified)).toEqual([]);
    });
});
