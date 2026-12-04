// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import ToolTraceView from '../ToolTraceView';
import type { ToolTraceItem } from '../chatTypes';
import { fakeChatHost } from '../testing/fakeChatHost';
import { WithChatHost } from '../testing/WithChatHost';

// chat-search-thumbnails-2026-11-25.md: a web search's grid draws a tile once its
// picture has loaded. One that fails (a thumbnail the server no longer has) never
// shows, not even for the moment it takes to fail; the grid shows once one tile has.
// chat-search-images-on-open-2026-12-04.md: none is fetched before the reader opens the line.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;
beforeEach(() => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
});

const noop = () => undefined;
const search: ToolTraceItem = {
    type: 'tool_result',
    tool: 'web_search',
    call_id: 'c1',
    step: 1,
    images: [
        { title: '一', page_url: 'https://example.com/1', image_url: 'https://example.com/1.jpg', thumbnail_url: 'https://example.com/1.jpg', thumbnail_id: 't-1' },
        { title: '二', page_url: 'https://example.com/2', image_url: 'https://example.com/2.jpg', thumbnail_url: 'https://example.com/2.jpg', thumbnail_id: 't-2' },
    ],
};

const show = () => act(() => root.render(
    <WithChatHost host={fakeChatHost()}>
        <ToolTraceView
            traces={[{ type: 'tool_start', tool: 'web_search', call_id: 'c1', step: 1 }, search]}
            isMobile={false}
            jobRows={{ rowFor: () => ({ kind: 'unknown' }) }}
            onExecuteOperation={async () => undefined}
            onRejectOperation={noop}
            onAnswerQuestion={noop}
            onAllowKindAlways={noop}
        />
    </WithChatHost>,
));

const openLine = () => act(() => {
    host.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click();
});
const tiles = () => Array.from(host.querySelectorAll<HTMLAnchorElement>('a[aria-label]')).filter((tile) => tile.querySelector('img'));
const grid = () => tiles()[0]?.closest<HTMLElement>('[class*="searchImages_"]') ?? null;
const fire = (tile: HTMLAnchorElement, type: 'load' | 'error') => act(() => {
    tile.querySelector('img')!.dispatchEvent(new Event(type));
});

describe("a web search's thumbnails", () => {
    it('are drawn only once their pictures have loaded, and never when they fail', () => {
        show();
        expect(host.querySelector('img')).toBeNull();
        openLine();
        expect(tiles()).toHaveLength(2);
        expect(tiles().every((tile) => tile.hidden)).toBe(true);
        expect(grid()?.hidden).toBe(true);

        fire(tiles()[0], 'error');
        expect(tiles()).toHaveLength(1);
        expect(grid()?.hidden).toBe(true);

        fire(tiles()[0], 'load');
        expect(tiles()[0].hidden).toBe(false);
        expect(grid()?.hidden).toBe(false);
    });

    it('load at once, not lazily: a picture that is not drawn would never load', () => {
        show();
        openLine();
        expect(tiles().every((tile) => tile.querySelector('img')!.getAttribute('loading') !== 'lazy')).toBe(true);
    });
});
