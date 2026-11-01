import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { styleSites } from '../../../../__tests__/style/styleSites';

/**
 * `.vw-paper-frame` deliberately has no height: a notebook's output frame is
 * sized from its content and the MHTML frame is a flex child taking the
 * leftover. Every other frame wants `.vw-paper-frame--fill`, and forgetting it
 * leaves the browser's 150px default for an `<iframe>` — which is how the
 * HTML "Plate" view, the TSX preview, the AsciiDoc preview and the embedded
 * PDF frame shipped between 2026-09-16 and 2026-09-20 (see
 * paper-frame-fill-2026-09-20.md).
 *
 * So the rule: a paper frame without `--fill` must say how tall it is on the
 * element itself — its own style (inline, or a class from the component's CSS
 * Module) sets `height` or `flex`.
 *
 * Elements are found with the TypeScript parser for the same reason
 * iframeSandbox.test.ts does it: `<` in ordinary code is not a tag.
 */

const srcDir = fileURLToPath(new URL('../../../..', import.meta.url));

const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === '__tests__' ? [] : walk(path);
        return entry.name.endsWith('.tsx') ? [path] : [];
    });

type Frame = { file: string; line: number; fill: boolean; sizedInline: boolean };

const collectPaperFrames = (): Frame[] => {
    const frames: Frame[] = [];
    for (const path of walk(srcDir)) {
        const text = readFileSync(path, 'utf8');
        if (!text.includes('vw-paper-frame')) continue;
        const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
        const visit = (node: ts.Node) => {
            if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText(sf) === 'iframe') {
                const attr = (name: string) =>
                    node.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(sf) === name);
                const className = attr('className')?.getText(sf) ?? '';
                if (className.includes('vw-paper-frame')) {
                    const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
                    const style = attr('style')?.getText(sf) ?? '';
                    frames.push({
                        file: path.slice(srcDir.length),
                        line: line + 1,
                        fill: className.includes('vw-paper-frame--fill'),
                        sizedInline: /\b(height|flex)\b/.test(style),
                    });
                }
            }
            ts.forEachChild(node, visit);
        };
        visit(sf);
    }
    return frames;
};

/** Frames whose module class sets the height (the inline check above only reads `style`). */
const moduleSized = new Set(
    styleSites()
        .filter((site) => site.tag === 'iframe' && site.classes.includes('vw-paper-frame'))
        .filter((site) =>
            site.modules.some((ref) => (ref.sheet.unconditional.get(ref.name) ?? []).some((decl) => decl.prop === 'height' || decl.prop === 'flex')),
        )
        .map((site) => `${site.rel}:${site.line}`),
);

const frames = collectPaperFrames().map((f) => ({ ...f, sizedInline: f.sizedInline || moduleSized.has(`${f.file}:${f.line}`) }));

describe('paper frame height', () => {
    it('finds the frames (parser health)', () => {
        expect(frames.filter((f) => f.fill).length).toBeGreaterThan(5);
    });

    it('gives every paper frame a height: --fill, or an inline height / flex', () => {
        const unsized = frames.filter((f) => !f.fill && !f.sizedInline).map((f) => `${f.file}:${f.line}`);
        expect(unsized).toEqual([]);
    });

    it('keeps the list of content-sized frames deliberate', () => {
        // Adding a frame here is a decision, not a default: the notebook
        // output is measured from its document, the MHTML frame is a flex
        // child. Anything that fills a viewer takes `--fill`.
        const contentSized = [...new Set(frames.filter((f) => !f.fill).map((f) => f.file))].sort();
        expect(contentSized).toEqual([
            'components/FileExplorer/Viewers/Code/IpynbPreview.tsx',
            'components/FileExplorer/Viewers/Specialized/MhtmlPreview.tsx',
        ]);
    });
});
