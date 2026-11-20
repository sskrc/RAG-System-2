// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import type { ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CardTitle } from '../CardBlocks';
import { InsideChatContext } from '../chatLayer';
import { PartScope } from '../partScope';
import ToolTraceView from '../ToolTraceView';
import { WithChatHost } from '../testing/WithChatHost';

// A part of the chat that is drawn with no `AIChat` around it puts the chat's scope round itself (partScope.tsx), because the scope is
// what sets the `--chat-x-*` its sheets read (chatScope.module.css). Inside an `AIChat` it adds nothing.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let mount: HTMLDivElement;
let root: Root;

beforeEach(() => {
    mount = document.createElement('div');
    document.body.append(mount);
    root = createRoot(mount);
});

afterEach(() => {
    act(() => root.unmount());
    mount.remove();
    document.documentElement.removeAttribute('data-theme');
});

const show = (ui: ReactElement) => act(() => root.render(ui));
const scopes = () => [...mount.querySelectorAll<HTMLElement>('[data-chat-theme]')];

describe('the scope of a part with no AIChat around it', () => {
    it('is put round the part: the scope\'s class, no box of its own, the theme dark', () => {
        show(<PartScope><i id="inside" /></PartScope>);
        expect(scopes()).toHaveLength(1);
        const [wrapper] = scopes();
        expect(wrapper.className).toMatch(/scope/);
        expect(wrapper.className).toMatch(/layer/);
        expect(wrapper.getAttribute('data-chat-theme')).toBe('dark');
        expect(wrapper.querySelector('#inside')).not.toBeNull();
    });

    it('is in the page\'s theme when the page says one (`<html data-theme>`), and dark when what it says is no theme of the chat\'s', () => {
        document.documentElement.setAttribute('data-theme', 'light');
        show(<PartScope><i /></PartScope>);
        expect(scopes()[0].getAttribute('data-chat-theme')).toBe('light');
        document.documentElement.setAttribute('data-theme', 'sepia');
        show(<PartScope><b /></PartScope>);
        expect(scopes()[0].getAttribute('data-chat-theme')).toBe('dark');
    });

    it('follows the page as it changes its theme, and says dark where there is no page to read (a server\'s render)', async () => {
        show(<PartScope><i /></PartScope>);
        expect(scopes()[0].getAttribute('data-chat-theme')).toBe('dark');
        await act(async () => {
            document.documentElement.setAttribute('data-theme', 'light');
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(scopes()[0].getAttribute('data-chat-theme')).toBe('light');
        await act(async () => {
            document.documentElement.removeAttribute('data-theme');
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(scopes()[0].getAttribute('data-chat-theme')).toBe('dark');
        // A server's render has the snapshot of the server, not the page's: the markup does not disagree with the first render of the client.
        document.documentElement.setAttribute('data-theme', 'light');
        expect(renderToString(<PartScope><i /></PartScope>)).toContain('data-chat-theme="dark"');
    });

    it('adds nothing inside an AIChat (the box above is the scope, in the theme AIChat was given)', () => {
        show(<InsideChatContext.Provider value><PartScope><i id="inside" /></PartScope></InsideChatContext.Provider>);
        expect(scopes()).toHaveLength(0);
        expect(mount.querySelector('#inside')).not.toBeNull();
    });

    it('is one for a part in a part: what is inside the scope is inside a scope', () => {
        show(<PartScope><PartScope><PartScope><i /></PartScope></PartScope></PartScope>);
        expect(scopes()).toHaveLength(1);
    });

    it('is what CardBlocks and ToolTraceView do for themselves', () => {
        show(<CardTitle>Save the note</CardTitle>);
        expect(scopes()).toHaveLength(1);
        expect(scopes()[0].textContent).toBe('Save the note');
        act(() => root.render(
            <WithChatHost>
                <ToolTraceView traces={[]} isMobile={false} jobRows={{ rowFor: () => ({}) as never }} onExecuteOperation={async () => undefined} onRejectOperation={() => undefined} onAnswerQuestion={() => undefined} onAllowKindAlways={() => undefined} />
            </WithChatHost>,
        ));
        expect(scopes()).toHaveLength(1);
    });

    it('is told `AIChat` is above by `AIChat` itself, and by nothing else', () => {
        const src = (file: string) => readFileSync(join(process.cwd(), 'src', 'chat', file), 'utf8');
        expect(src('AIChatCore.tsx')).toMatch(/<InsideChatContext\.Provider value>/);
        expect(src('partScope.tsx')).toMatch(/<InsideChatContext\.Provider value>/);
        for (const file of ['CardBlocks.tsx', 'ToolTraceView.tsx']) expect(src(file), file).toMatch(/PartScope/);
    });
});
