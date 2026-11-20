// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import ComposerAttachments from '../ComposerAttachments';
import ToolTraceView from '../ToolTraceView';
import { fakeChatHost } from '../testing/fakeChatHost';
import { WithChatHost } from '../testing/WithChatHost';

// A bar of progress (a job's, an upload's) is `height: 100%` of a track. The track used to come from the app's own
// stylesheet (the web app's `.ai-tool-progress-track`), so on a page with none the bar had no height and did not move
// (U1c2 took the name away and the height went with it). The chat's track is `chatControls.skin.css`'s, and this holds
// that the parts wear it, and that it says the height and the slide. What a browser draws of it is
// examples/modalLayerCheck.mjs.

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

describe('the track of a bar of progress', () => {
    it('is worn by the track of a job that is running, and the slide by its bar (its progress is not known)', () => {
        act(() => root.render(
            <WithChatHost host={fakeChatHost()}>
                <ToolTraceView
                    traces={[{ type: 'tool_start', tool: 'ffmpeg_convert', call_id: 'c1', step: 1 }]}
                    isMobile={false}
                    jobRows={{ rowFor: () => ({ kind: 'unknown' }) }}
                    onExecuteOperation={async () => undefined}
                    onRejectOperation={noop}
                    onAnswerQuestion={noop}
                    onAllowKindAlways={noop}
                    live
                />
            </WithChatHost>,
        ));
        const progress = host.querySelector('[class*="inlineProgress_"]')!;
        const track = progress.firstElementChild!;
        expect(track.className).toMatch(/chat-ctl-progress-track/);
        expect(track.firstElementChild!.className).toMatch(/chat-ctl-progress-indeterminate/);
    });

    it('shows a determinate bar and percentage when tool_progress reports percentage and stage', () => {
        act(() => root.render(
            <WithChatHost host={fakeChatHost()}>
                <ToolTraceView
                    traces={[{ type: 'tool_start', tool: 'generate_video', call_id: 'c2', step: 1, progress: '42% 生成中' }]}
                    isMobile={false}
                    jobRows={{ rowFor: () => ({ kind: 'unknown' }) }}
                    onExecuteOperation={async () => undefined}
                    onRejectOperation={noop}
                    onAnswerQuestion={noop}
                    onAllowKindAlways={noop}
                    live
                />
            </WithChatHost>,
        ));
        const progress = host.querySelector('[class*="inlineProgress_"]')!;
        const track = progress.firstElementChild!;
        expect(track.getAttribute('role')).toBe('progressbar');
        expect(track.getAttribute('aria-valuenow')).toBe('42');
        expect((track.firstElementChild as HTMLElement).style.width).toBe('42%');
        expect(track.firstElementChild!.className).not.toMatch(/chat-ctl-progress-indeterminate/);
        expect(progress.textContent).toContain('42%');
        expect(progress.textContent).toContain('生成中');
    });

    it('is worn by the track of an upload, whose bar says how far it is', () => {
        act(() => root.render(
            <ComposerAttachments
                attachments={[{ id: 'u1', kind: 'audio', name: 'voice.wav', mime: 'audio/wav', size: 10, uploadState: 'uploading', uploadProgress: 0.4 }]}
                attachmentNotice={null}
                onRemove={noop}
            />,
        ));
        const track = host.querySelector('[class*="uploadTrack"]')!;
        expect(track.className).toMatch(/chat-ctl-progress-track/);
        expect((track.firstElementChild as HTMLElement).style.width).toBe('40%');
        expect(track.firstElementChild!.className).not.toMatch(/chat-ctl-progress-indeterminate/);
    });

    it('says its height and clips the bar, and the slide is a keyframes the sheet has', () => {
        const css = readFileSync(join(__dirname, '..', 'chatControls.skin.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
        const rule = (selector: string) => new RegExp(`${selector.replace('.', '\\.')}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';
        expect(rule('.chat-ctl-progress-track')).toMatch(/height:\s*5px/);
        expect(rule('.chat-ctl-progress-track')).toMatch(/overflow:\s*hidden/);
        expect(rule('.chat-ctl-progress-track')).toMatch(/background:\s*var\(--chat-x-surface-active\)/);
        expect(rule('.chat-ctl-progress-indeterminate')).toMatch(/animation:\s*chat-ctl-progress-slide\b/);
        expect(css).toMatch(/@keyframes chat-ctl-progress-slide\s*\{/);
    });
});
