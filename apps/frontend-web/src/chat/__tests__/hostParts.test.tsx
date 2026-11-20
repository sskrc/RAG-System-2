// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import ToolTraceView from '../ToolTraceView';
import { CardSummary } from '../CardBlocks';
import { WithChatHost } from '../testing/WithChatHost';
import { fakeChatHost } from '../testing/fakeChatHost';
import { HostPart, PartScope } from '../partScope';
import { InsideChatContext } from '../chatLayer';
import type { ChatCardBodyProps } from '../chatHost';
import type { ToolTraceItem } from '../chatTypes';

// What an app gave the chat to draw (`cardKinds`, `FilePreview`, `FileThumbnail`, `ThumbnailSync`, `PlacePicker`, `BackLayer`) is the app's markup in
// the app's CSS: the chat's reset is unlayered, so it would outweigh a rule of the app's that is in a layer whatever its weight, and the pieces are
// drawn in a box that the reset does not reach (`data-chat-host-part`, partScope.tsx). What the chat draws inside one (`CardBlocks`) is reset again.
// (chatHostPieces.test.tsx holds the other pieces: each is inside one.)

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const cleanup: Array<() => void> = [];
afterEach(() => { for (const undo of cleanup.splice(0)) undo(); });

const card = (kind: string): ToolTraceItem => ({
    type: 'tool_result', tool: 'save_note', call_id: 'c1', step: 1, content: 'wait', operation_status: 'pending',
    pending_operation: {
        operation_id: 'op1', kind: 'host_tool', approval_key: 'host:notes:save', target: { path: '', name: 'Save' },
        preview: { summary: 's', warning: '' }, card: { title: 't', summary: 's', kind, approval_key: 'host:notes:save' },
    },
});

const mountTrace = (trace: ToolTraceItem, cardKinds: Record<string, React.ComponentType<ChatCardBodyProps>>) => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    act(() => root.render(
        <WithChatHost host={fakeChatHost({ cardKinds })}>
            <InsideChatContext.Provider value>
                <ToolTraceView traces={[trace]} isMobile={false} jobRows={{ rowFor: () => ({ kind: 'unknown' }) }} onExecuteOperation={async () => undefined}
                    onRejectOperation={() => undefined} onAnswerQuestion={() => undefined} onAllowKindAlways={() => undefined} />
            </InsideChatContext.Provider>
        </WithChatHost>,
    ));
    cleanup.push(() => { act(() => root.unmount()); host.remove(); });
    return host;
};

const HostBody = () => (
    <div id="app-card">
        <CardSummary>drawn by the chat, in the app\'s card</CardSummary>
    </div>
);

describe('the pieces of the app\'s', () => {
    it('a card of the app\'s own kind is in a host part, and the chat\'s own part in it is in a reset of its own', () => {
        const host = mountTrace(card('note'), { note: HostBody });
        const mark = host.querySelector('[data-chat-host-part]');
        expect(mark).not.toBeNull();
        expect(mark!.querySelector('#app-card')).not.toBeNull();
        // `CardSummary` is the chat's: it is round itself in a box the reset reaches again.
        const own = mark!.querySelector('[data-chat-own]');
        expect(own).not.toBeNull();
        expect(own!.textContent).toContain('drawn by the chat');
        expect(mark!.querySelectorAll('[data-chat-own]')).toHaveLength(1);
    });

    it('the generic card, which is the chat\'s own, is in no host part', () => {
        const host = mountTrace(card('nobody-has-this-kind'), { note: HostBody });
        expect(host.querySelector('[data-chat-host-part]')).toBeNull();
        expect(host.querySelector('[data-chat-own]')).toBeNull();
    });

    it('a part is in no host part, and adds no reset of its own, in an AIChat but not in a piece of the app\'s', () => {
        const host = document.createElement('div');
        document.body.append(host);
        const root = createRoot(host);
        act(() => root.render(<InsideChatContext.Provider value><PartScope><i id="plain" /></PartScope><HostPart><PartScope><PartScope><i id="in-part" /></PartScope></PartScope></HostPart></InsideChatContext.Provider>));
        cleanup.push(() => { act(() => root.unmount()); host.remove(); });
        expect(host.querySelector('#plain')!.closest('[data-chat-own], [data-chat-host-part]')).toBeNull();
        expect(host.querySelector('#in-part')!.closest('[data-chat-own]')).not.toBeNull();
        expect(host.querySelectorAll('[data-chat-own]')).toHaveLength(1);
        expect(host.querySelector('[data-chat-own]')!.closest('[data-chat-host-part]')).not.toBeNull();
    });

    it('every piece the chat draws for the app is drawn through `HostPart`', () => {
        const src = (file: string) => readFileSync(join(process.cwd(), 'src', 'chat', file), 'utf8');
        const core = src('AIChatCore.tsx');
        expect(core).toMatch(/<HostPart><ThumbnailSync ids=\{thumbnailIds\} \/><\/HostPart>/);
        expect(core).toMatch(/<HostPart>\s*<Layer onBack=\{filePreview\.reset\}>[\s\S]*<\/Layer>\s*<\/HostPart>/);
        expect(src('ApprovalCard.tsx')).toMatch(/<HostPart><Body /);
        expect(src('PresentedFiles.tsx')).toMatch(/<HostPart><FileThumbnail /);
        for (const file of ['QuestionCard.tsx', 'AttachmentActions.tsx']) expect(src(file), file).toMatch(/<HostPart>\s*<PlacePicker/);
        // And no other place renders a piece of the host's by its name.
        const FROM_HOST = /<(?:FilePreview|FileThumbnail|ThumbnailSync|PlacePicker|BackLayer|Layer|Body)\b/g;
        const where = (file: string) => (src(file).match(FROM_HOST) ?? []).length;
        expect({ core: where('AIChatCore.tsx'), approval: where('ApprovalCard.tsx'), presented: where('PresentedFiles.tsx'), question: where('QuestionCard.tsx'), attachment: where('AttachmentActions.tsx') })
            .toEqual({ core: 3, approval: 2, presented: 1, question: 1, attachment: 1 });
    });

    it('the reset skips them and comes back round the chat\'s own part in them', () => {
        const css = readFileSync(join(process.cwd(), 'src', 'chat', 'chatScope.skin.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ');
        expect(css).toContain(':where([data-chat-ui], [data-ai-chat-layer], [data-chat-own]), :where([data-chat-ui], [data-ai-chat-layer], [data-chat-own]) :where(:not([data-chat-host-part], [data-chat-host-part] *)), :where([data-chat-own], [data-chat-own] *) { margin: 0; padding: 0; box-sizing: border-box; }');
        expect(readFileSync(join(process.cwd(), 'src', 'chat', 'chatScope.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ')).toContain('.hostPart { display: contents; }');
    });
});
