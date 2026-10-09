import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import ToolTraceView from '../ToolTraceView';
import type { ToolTraceItem } from '../chatTypes';
import { isChatImageSrc } from '../chatImagePolicy';

const ORIGIN = 'https://rag.example';

describe('isChatImageSrc', () => {
    // security-review-2026-10-07.md SC-53: the chat draws its own pictures
    // only; another URL of this origin is a cookie-carrying GET.
    it('takes the chat attachments, data: and blob: from this origin', () => {
        for (const src of [
            '/api/fs/ai/chat/attachments/abc123',
            `${ORIGIN}/api/fs/ai/chat/attachments/abc123`,
            'data:image/png;base64,AAAA',
            `blob:${ORIGIN}/0b3c7d1e-0000-4000-8000-000000000000`,
        ]) {
            expect(isChatImageSrc(src, ORIGIN), src).toBe(true);
        }
    });

    it('refuses the rest of this origin and every other host', () => {
        for (const src of [
            '/api/auth/logout',
            '/api/auth/frontchannel-logout?sid=x',
            '/api/fs/files/abc/thumbnail',
            '/api/fs/ai/chat/attachments/',
            '/api/fs/ai/chat/attachments/a/b',
            '/api/fs/ai/chat/attachments/../../../auth/logout',
            '/api/fs/ai/chat/attachments/%2e%2e/%2e%2e/%2e%2e/auth/logout',
            '/api/fs/ai/chat/attachments/abc?x=1',
            'images/a.png',
            'https://evil.example/p.png?q=secret',
            '//evil.example/p.png',
            'blob:https://evil.example/0b3c7d1e',
        ]) {
            expect(isChatImageSrc(src, ORIGIN), src).toBe(false);
        }
    });
});

const noop = () => undefined;

describe('the tool trace image grid', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    // SC-52: a search's or an MCP server's image results are links; nothing
    // is fetched from where they point.
    it('draws no picture from elsewhere', () => {
        // The suite runs without a DOM; the grid asks the page's origin.
        vi.stubGlobal('window', { location: { origin: ORIGIN } });
        const trace: ToolTraceItem = {
            type: 'tool_result',
            tool: 'web_search',
            call_id: 'c1',
            step: 1,
            content: 'results',
            images: [{
                title: 'cat',
                thumbnail_url: 'https://evil.example/t.png?q=secret',
                image_url: 'https://evil.example/i.png?q=secret',
                page_url: 'https://evil.example/page',
            }],
        };
        const html = renderToStaticMarkup(
            <ToolTraceView
                traces={[trace]}
                messageIndex={0}
                isMobile={false}
                imageUpscaleJobs={[]}
                conversionRows={{ rowFor: () => ({ kind: 'unknown' }) }}
                expandedTraceThinking={new Set()}
                expandedDiffs={new Set()}
                expandedCode={new Set()}
                expandedSubagents={new Set()}
                onToggleTraceThinking={noop}
                onToggleDiff={noop}
                onToggleCode={noop}
                onToggleSubagent={noop}
                onExecuteOperation={async () => undefined}
                onRejectOperation={noop}
                onAllowKindAlways={noop}
                onOpenVideoAt={noop}
            />,
        );
        expect(html).toContain('href="https://evil.example/page"');
        expect(html).not.toMatch(/<img[^>]+evil\.example/);
    });
});
