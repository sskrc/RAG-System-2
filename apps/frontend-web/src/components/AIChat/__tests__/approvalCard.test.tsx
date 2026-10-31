// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import ToolTraceView from '../ToolTraceView';
import { WithChatHost } from './WithChatHost';
import type { ToolTraceItem } from '../chatTypes';
import { ARGUMENT_PREVIEW_CHARS, alwaysAllowKey, collapsedArguments, isRowScopedKey, keysInScope } from '../operationFollowUp';

const noop = () => undefined;

const mcpCard = (argumentsText: string): ToolTraceItem => ({
    type: 'tool_result',
    tool: 'mcp__mail__send',
    call_id: 'c1',
    step: 1,
    content: 'MCP tool の実行にはユーザー確認が必要です。',
    pending_operation: {
        operation_id: 'op1',
        kind: 'mcp_call',
        approval_key: 'mcp_call:mail/send',
        target: { path: 'mail/send' },
        preview: { summary: 'MCP mail の send を実行します。', arguments: argumentsText },
    },
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const view = (trace: ToolTraceItem) => (
    <WithChatHost>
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

describe('collapsedArguments', () => {
    it('cuts a single long line too, and says how much is left', () => {
        const text = `{"body": "${'x'.repeat(5_000)}"}`;
        const collapsed = collapsedArguments(text) ?? '';
        expect(collapsed.length).toBeLessThan(ARGUMENT_PREVIEW_CHARS + 20);
        expect(collapsed).toMatch(/… \(\+\d+\)$/);
        expect(collapsedArguments('{"a": 1}')).toBeNull();
    });
});

describe('alwaysAllowKey', () => {
    // security-review-2026-10-06.md SR-66: "always allow" on an MCP card
    // remembers the server and the tool, never the bare kind.
    it('takes the approval key, else the kind, and never a bare mcp_call', () => {
        expect(alwaysAllowKey({ kind: 'mcp_call', approval_key: 'mcp_call:mail/send' })).toBe('mcp_call:mail/send');
        expect(alwaysAllowKey({ kind: 'mcp_call' })).toBe('');
        expect(alwaysAllowKey({ kind: 'write_file' })).toBe('write_file');
        expect(alwaysAllowKey(undefined)).toBe('');
    });
});

describe('row-scoped always-allow keys', () => {
    // security-review-fixes-2026-10-10.md SD-73: a read, a search and a delegation
    // allowed for one model row are not still allowed after the conversation
    // or its model changes; the other kinds stay for the tab.
    it('counts a row key only where it was given, and the rest everywhere', () => {
        expect(['read_tool:parent+child:read_file', 'web_search:parent', 'task_delegate:a+b'].every(isRowScopedKey)).toBe(true);
        expect(['mcp_call:mail/send', 'write_file'].some(isRowScopedKey)).toBe(false);
        const grants = [
            { key: 'read_tool:parent:read_file', scope: 's1|parent' },
            { key: 'web_search:other', scope: 's2|other' },
            { key: 'write_file', scope: null },
        ];
        expect(keysInScope(grants, 's1|parent')).toEqual(['read_tool:parent:read_file', 'write_file']);
        expect(keysInScope(grants, 's1|other')).toEqual(['write_file']);
        expect(keysInScope(grants, 's2|other')).toEqual(['web_search:other', 'write_file']);
    });

    it('takes the approval key a card carries, row and all', () => {
        expect(alwaysAllowKey({ kind: 'read_tool', approval_key: 'read_tool:row:read_file' })).toBe('read_tool:row:read_file');
    });
});
