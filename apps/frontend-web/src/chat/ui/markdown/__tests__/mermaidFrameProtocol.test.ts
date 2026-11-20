import { describe, expect, it } from 'vitest';
import {
    MERMAID_FRAME_ERROR,
    MERMAID_FRAME_READY,
    MERMAID_FRAME_RENDER,
    MERMAID_FRAME_RESULT,
    parseFrameReply,
    parseRenderRequest,
} from '../mermaidFrame/protocol';

// The wire between the chat and the host's Mermaid frame: what each side accepts, and nothing else. The names are
// the agreement with the host's page, so they are held here (a host built against them must keep working).

describe('the names on the wire', () => {
    it('are the agreement with the host\'s page', () => {
        expect([MERMAID_FRAME_READY, MERMAID_FRAME_RENDER, MERMAID_FRAME_RESULT, MERMAID_FRAME_ERROR]).toEqual([
            'mermaid-frame:ready',
            'mermaid-frame:render',
            'mermaid-frame:result',
            'mermaid-frame:error',
        ]);
    });
});

describe('what the frame accepts', () => {
    it('is a request with a number, a string, and plain strings and booleans', () => {
        expect(parseRenderRequest({ type: MERMAID_FRAME_RENDER, id: 3, chart: 'graph TD; A-->B', themeVariables: { darkMode: true, primaryColor: '#123456' } })).toEqual({
            type: MERMAID_FRAME_RENDER,
            id: 3,
            chart: 'graph TD; A-->B',
            themeVariables: { darkMode: true, primaryColor: '#123456' },
        });
    });

    it('is nothing else', () => {
        const ok = { type: MERMAID_FRAME_RENDER, id: 1, chart: 'a', themeVariables: {} };
        for (const bad of [
            null, undefined, 'text', 5, [],
            { ...ok, type: 'other' },
            { ...ok, id: '1' },
            { ...ok, chart: 5 },
            { ...ok, themeVariables: null },
            { ...ok, themeVariables: [] },
            { ...ok, themeVariables: { a: 5 } },
            { ...ok, themeVariables: { a: { b: 'c' } } },
        ]) {
            expect(parseRenderRequest(bad), JSON.stringify(bad)).toBeNull();
        }
        expect(parseRenderRequest(ok)).not.toBeNull();
    });
});

describe('what the chat accepts from the frame', () => {
    it('is ready, a result for a request, and an error for a request', () => {
        expect(parseFrameReply({ type: MERMAID_FRAME_READY, extra: 1 })).toEqual({ type: MERMAID_FRAME_READY });
        expect(parseFrameReply({ type: MERMAID_FRAME_RESULT, id: 2, svg: '<svg/>' })).toEqual({ type: MERMAID_FRAME_RESULT, id: 2, svg: '<svg/>' });
        expect(parseFrameReply({ type: MERMAID_FRAME_ERROR, id: 2, message: 'Parse error' })).toEqual({ type: MERMAID_FRAME_ERROR, id: 2, message: 'Parse error' });
    });

    it('is nothing else', () => {
        for (const bad of [
            null, undefined, 'text', 5,
            { type: 'other' },
            { type: MERMAID_FRAME_RESULT, id: '2', svg: '<svg/>' },
            { type: MERMAID_FRAME_RESULT, id: 2, svg: 5 },
            { type: MERMAID_FRAME_RESULT, id: 2 },
            { type: MERMAID_FRAME_ERROR, id: 2, message: 5 },
            { type: MERMAID_FRAME_ERROR, message: 'no id' },
        ]) {
            expect(parseFrameReply(bad), JSON.stringify(bad)).toBeNull();
        }
    });
});
