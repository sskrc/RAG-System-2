import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import GrowiMarkdownPreview from '../../components/Markdown/GrowiMarkdownPreview';
import { sanitizeSchema } from '../../components/Markdown/markdownSanitizeSchema';

// security-review-2026-10-10.md SD-5: `<picture><source srcset>` is an image
// address the asset resolver (which reads `<img src>` only) never sees.

const PICTURE =
    '<picture><source srcset="https://evil.example/p.png?q=secret" media="(min-width: 1px)"><img alt="x"></picture>';

const render = (markdown: string, resolve?: (url: string) => string) =>
    renderToStaticMarkup(
        <GrowiMarkdownPreview content={markdown} variant="light" resolveAssetUrl={resolve} />,
    );

describe('the sanitize table', () => {
    it('has no picture or source, and no element that can carry srcSet', () => {
        expect(sanitizeSchema.tagNames).not.toContain('picture');
        expect(sanitizeSchema.tagNames).not.toContain('source');
        expect(Object.keys(sanitizeSchema.attributes ?? {})).not.toContain('source');
        const carriers = Object.entries(sanitizeSchema.attributes ?? {}).filter(([, list]) =>
            (list ?? []).some((entry) => (Array.isArray(entry) ? entry[0] : entry).toLowerCase() === 'srcset'),
        );
        expect(carriers).toEqual([]);
    });

    it('still allows what the documents use', () => {
        for (const tag of ['img', 'figure', 'figcaption', 'mark', 'small', 'button', 'a', 'table']) {
            expect(sanitizeSchema.tagNames, tag).toContain(tag);
        }
    });
});

describe('a file preview', () => {
    it('draws no request for the srcset of a <picture>', () => {
        const html = render(PICTURE);
        expect(html).not.toContain('evil.example');
        expect(html).not.toContain('srcset');
        expect(html).not.toContain('<source');
        expect(html).not.toContain('<picture');
    });

    it('does not take srcset on an <img> or a <source> by itself', () => {
        const html = render(
            '<img src="/a.png" srcset="https://evil.example/p.png 2x">\n\n<video><source srcset="https://evil.example/v.png"></video>',
        );
        expect(html).not.toContain('evil.example');
        expect(html).not.toContain('srcset');
    });
});

describe('an <img> that was inside <picture>', () => {
    it('is left alone, without the <source> that was drawn first', () => {
        const html = render('<picture><source srcset="/api/auth/logout"><img src="/a.png" alt="x"></picture>');
        expect(html).toContain('<img src="/a.png"');
        expect(html).not.toContain('/api/auth/logout');
    });

    it('is still resolved against the file by a file preview', () => {
        const html = render(
            '<picture><source srcset="x.webp"><img src="images/a.png" alt="x"></picture>',
            (url) => `/resolved/${url}`,
        );
        expect(html).toContain('/resolved/images/a.png');
        expect(html).not.toContain('x.webp');
    });
});

// The .md and notebook previews draw Markdown through GrowiMarkdownPreview, so
// one table covers them. A second renderer would have its own table: the chat's
// is the chat's own (`ChatMarkdown` and its sanitizer, in `chat/ui/markdown/`,
// held by the chat's own tests: what a model writes is drawn there, with the
// colours and the limits of the chat).
describe('who draws Markdown', () => {
    const srcRoot = join(__dirname, '..', '..');
    const files = (dir: string): string[] =>
        readdirSync(dir).flatMap((name) => {
            const path = join(dir, name);
            if (statSync(path).isDirectory()) return name === '__tests__' ? [] : files(path);
            return /\.(ts|tsx)$/.test(name) && !/\.test\./.test(name) ? [path] : [];
        });

    it('keeps the Markdown renderer and the sanitize table in components/Markdown/ and the chat\'s own (chat/ui/markdown/) only', () => {
        const users = files(srcRoot)
            .map((path) => [path, relative(srcRoot, path)])
            .filter(([path]) => /from 'react-markdown'|from 'rehype-raw'|from 'rehype-sanitize'/.test(readFileSync(path, 'utf8')))
            .map(([, rel]) => rel.split(sep).join('/'))
            .sort();
        // remarkPipeline.ts only imports a type from react-markdown, and
        // markdownBlocks.ts reads where the blocks are with it and draws nothing.
        expect(users).toEqual([
            'chat/ui/markdown/ChatMarkdown.tsx',
            'chat/ui/markdown/markdownBlocks.ts',
            'chat/ui/markdown/remarkPipeline.ts',
            'chat/ui/markdown/sanitizeSchema.ts',
            'components/Markdown/GrowiMarkdownPreview.tsx',
            'components/Markdown/markdownSanitizeSchema.ts',
            'components/Markdown/remarkPipeline.ts',
        ]);
    });

    it('is what the file previews call', () => {
        for (const path of [
            join(srcRoot, 'components/FileExplorer/Viewers/Code/PaperMarkdownPreview.tsx'),
            join(srcRoot, 'components/FileExplorer/Viewers/Code/IpynbPreview.tsx'),
        ]) {
            expect(readFileSync(path, 'utf8'), path).toContain('<GrowiMarkdownPreview');
        }
    });
});
