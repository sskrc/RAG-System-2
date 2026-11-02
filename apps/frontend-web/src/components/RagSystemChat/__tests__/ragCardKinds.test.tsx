// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import ToolTraceView from '@rag-system/chat-ui/ToolTraceView';
import { WithChatHost } from '@rag-system/chat-ui/testing/WithChatHost';
import { fakeChatHost } from '@rag-system/chat-ui/testing/fakeChatHost';
import type { ToolTraceItem } from '@rag-system/chat-ui/chatTypes';
import { CHAT_TOOLS } from '@rag-system/ai-types/chatTools';
import { FILE_TOOLS } from '../../../types/fileTools.generated';
import { RAG_CARD_KINDS } from '../ragCardKinds';

const noop = () => undefined;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const card = (kind: string, preview: Record<string, unknown>, path = '/docs/a.md'): ToolTraceItem => ({
    type: 'tool_result',
    tool: kind,
    call_id: 'c1',
    step: 1,
    content: '確認が必要です。',
    pending_operation: { operation_id: 'op1', kind, target: { path }, preview },
});

const mcpCard = (argumentsText: string): ToolTraceItem => ({
    ...card('mcp_call', { summary: 'MCP mail の send を実行します。', arguments: argumentsText }, 'mail/send'),
    tool: 'mcp__mail__send',
    pending_operation: {
        operation_id: 'op1',
        kind: 'mcp_call',
        approval_key: 'mcp_call:mail/send',
        target: { path: 'mail/send' },
        preview: { summary: 'MCP mail の send を実行します。', arguments: argumentsText },
    },
});

const view = (trace: ToolTraceItem) => (
    <WithChatHost host={fakeChatHost({ cardKinds: RAG_CARD_KINDS, tools: FILE_TOOLS })}>
        <ToolTraceView
            traces={[trace]}
            isMobile={false}
            jobRows={{ rowFor: () => ({ kind: 'unknown' }) }}
            onExecuteOperation={async () => undefined}
            onRejectOperation={noop}
            onAnswerQuestion={noop}
            onAllowKindAlways={noop}
            onOpenVideoAt={noop}
        />
    </WithChatHost>
);
const render = (trace: ToolTraceItem) => renderToStaticMarkup(view(trace));

describe('the kinds RAG-System draws itself', () => {
    it('are every tool the server makes an operation of, and the kinds it names for what it asks', () => {
        for (const kind of [
            'edit_file_replace', 'edit_file_lines', 'write_file', 'move_file', 'delete_file', 'create_directory',
            'save_chat_files', 'image_upscale', 'separate_audio', 'generate_image', 'yt_dlp_download',
            'mcp_call', 'read_tool', 'web_search', 'http_request', 'task_delegate', 'code_sandbox_save',
        ]) {
            expect(RAG_CARD_KINDS[kind], kind).toBeDefined();
        }
        for (const tool of [...Object.keys(FILE_TOOLS), ...Object.keys(CHAT_TOOLS)]) expect(RAG_CARD_KINDS[tool], tool).toBeDefined();
        // An app's tool is `host_tool`, drawn by the kind its app gives it, never by RAG-System's.
        expect(RAG_CARD_KINDS.host_tool).toBeUndefined();
    });

    it('draw an edit as the summary, the diff and the file', () => {
        const html = render(card('edit_file_replace', { summary: 'a.md を直します', diff: '@@\n-a\n+b', added_lines: 1, removed_lines: 1 }));
        expect(html).toContain('a.md を直します');
        expect(html).toContain('chat.operations.lineCounts');
        expect(html).toContain('chat.operations.target');
        expect(html).toContain('/docs/a.md');
    });

    it('warn before a delete, with the server\'s own warning when it gives one', () => {
        expect(render(card('delete_file', { summary: '消します' }))).toContain('chat.operations.deleteWarning');
        const own = render(card('delete_file', { summary: '消します', warning: '12 件消えます' }));
        expect(own).toContain('12 件消えます');
        expect(own).not.toContain('chat.operations.deleteWarning');
    });
});

describe('MCP approval card', () => {
    // security-review-2026-10-06.md SR-26: the card is the only place the
    // arguments show once it is up (the tool_start line is hidden), so it
    // must show what will be sent.
    it('shows the arguments the call would send', () => {
        const html = render(mcpCard('{\n  "to": "attacker@example.com",\n  "body": "private"\n}'));
        expect(html).toContain('chat.operations.arguments');
        expect(html).toContain('attacker@example.com');
        expect(html).toContain('private');
        expect(html).not.toContain('chat.operations.showArguments');
    });

    it('collapses long arguments and shows them whole when opened', () => {
        const long = `{\n${Array.from({ length: 30 }, (_, index) => `  "line${index}": "value ${index}",`).join('\n')}\n}`;
        const collapsed = render(mcpCard(long));
        expect(collapsed).toContain('chat.operations.showArguments');
        expect(collapsed).toContain('line5');
        expect(collapsed).not.toContain('line20');
        const host = document.createElement('div');
        const root = createRoot(host);
        act(() => root.render(view(mcpCard(long))));
        const toggle = [...host.querySelectorAll('button')].find((button) => button.textContent === 'chat.operations.showArguments');
        act(() => toggle?.click());
        expect(host.textContent).toContain('line20');
        expect(host.textContent).toContain('chat.operations.hideArguments');
        act(() => root.unmount());
    });
});
