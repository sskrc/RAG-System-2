import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import GrowiMarkdownPreview from '@rag-system/ui-kit/markdown/GrowiMarkdownPreview';
import { sanitizeSchema } from '@rag-system/ui-kit/markdown/markdownSanitizeSchema';
import { isLocalImageSrc } from '@rag-system/ui-kit/markdown/imagePolicy';
import { chatPictures } from '@rag-system/chat-ui/chatImagePolicy';
import { ragChatTransport } from '../../components/RagSystemChat/ragChatTransport';
import { chatDir, kitDir } from '../sourceRoots';

// security-review-2026-10-10.md SD-5: `<picture><source srcset>` is an image
// address the image policy (which reads `<img src>` only) never sees.

const ORIGIN = 'https://rag.example';
const PICTURE =
    '<picture><source srcset="https://evil.example/p.png?q=secret" media="(min-width: 1px)"><img alt="x"></picture>';

const render = (markdown: string, allow?: (src: string) => boolean, resolve?: (url: string) => string) =>
    renderToStaticMarkup(
        <GrowiMarkdownPreview content={markdown} variant="light" allowImageSrc={allow} resolveAssetUrl={resolve} />,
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

describe.each([
    ['the chat (isChatImageSrc)', (src: string) => chatPictures(ragChatTransport.attachmentUrl).mayLoad(src, ORIGIN)],
    ['a file preview with a policy (isLocalImageSrc)', (src: string) => isLocalImageSrc(src, ORIGIN)],
    ['a file preview without a policy', undefined],
])('%s', (_name, allow) => {
    it('draws no request for the srcset of a <picture>', () => {
        const html = render(PICTURE, allow);
        expect(html).not.toContain('evil.example');
        expect(html).not.toContain('srcset');
        expect(html).not.toContain('<source');
        expect(html).not.toContain('<picture');
    });

    it('does not take srcset on an <img> or a <source> by itself', () => {
        const html = render(
            '<img src="/a.png" srcset="https://evil.example/p.png 2x">\n\n<video><source srcset="https://evil.example/v.png"></video>',
            allow,
        );
        expect(html).not.toContain('evil.example');
        expect(html).not.toContain('srcset');
    });
});

describe('an <img> that was inside <picture>', () => {
    it('goes through the image policy as an ordinary <img>', () => {
        const html = render(
            '<picture><source srcset="/api/auth/logout"><img src="https://evil.example/p.png" alt="x"></picture>',
            (src) => chatPictures(ragChatTransport.attachmentUrl).mayLoad(src, ORIGIN),
        );
        expect(html).not.toContain('<img');
        expect(html).not.toContain('/api/auth/logout');
        expect(html).toContain('href="https://evil.example/p.png"');
    });

    it('is still resolved against the file by a file preview', () => {
        const html = render(
            '<picture><source srcset="x.webp"><img src="images/a.png" alt="x"></picture>',
            undefined,
            (url) => `/resolved/${url}`,
        );
        expect(html).toContain('/resolved/images/a.png');
        expect(html).not.toContain('x.webp');
    });
});

// The chat's reply, the tool trace, the sub-agent's report, and the .md and
// notebook previews all draw Markdown through GrowiMarkdownPreview, so one
// table covers them. A second renderer would have its own table.
describe('who draws Markdown', () => {
    // The app's sources, the kit's and the chat's (the packages the install puts in node_modules): the Markdown renderer is the kit's.
    const srcRoot = join(__dirname, '..', '..');
    const kitRoot = kitDir.slice(0, -1);
    const chatRoot = chatDir.slice(0, -1);
    const files = (dir: string): string[] =>
        readdirSync(dir).flatMap((name) => {
            const path = join(dir, name);
            if (statSync(path).isDirectory()) return name === '__tests__' ? [] : files(path);
            return /\.(ts|tsx)$/.test(name) && !/\.test\./.test(name) ? [path] : [];
        });

    it('keeps the Markdown renderer and the sanitize table in markdown/ of the kit only', () => {
        const users = [
            ...files(srcRoot).map((path) => [path, relative(srcRoot, path)]),
            ...files(kitRoot).map((path) => [path, `ui-kit/${relative(kitRoot, path)}`]),
            ...files(chatRoot).map((path) => [path, `chat-ui/${relative(chatRoot, path)}`]),
        ]
            .filter(([path]) => /from 'react-markdown'|from 'rehype-raw'|from 'rehype-sanitize'/.test(readFileSync(path, 'utf8')))
            .map(([, rel]) => rel.split(sep).join('/'))
            .sort();
        // remarkPipeline.ts only imports a type from react-markdown.
        expect(users).toEqual([
            'ui-kit/markdown/GrowiMarkdownPreview.tsx',
            'ui-kit/markdown/markdownSanitizeSchema.ts',
            'ui-kit/markdown/remarkPipeline.ts',
        ]);
    });

    it('is what the chat, the trace, the report and the file previews call', () => {
        for (const path of [
            join(chatRoot, 'ChatMessage.tsx'),
            join(chatRoot, 'ToolTraceView.tsx'),
            join(srcRoot, 'components/FileExplorer/Viewers/Code/PaperMarkdownPreview.tsx'),
            join(srcRoot, 'components/FileExplorer/Viewers/Code/IpynbPreview.tsx'),
        ]) {
            expect(readFileSync(path, 'utf8'), path).toContain('<GrowiMarkdownPreview');
        }
    });
});
