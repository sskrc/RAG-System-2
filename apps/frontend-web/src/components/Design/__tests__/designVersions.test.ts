import { describe, expect, it } from 'vitest';
import type { Message } from '../../../chat/chatTypes';
import { collectDesigns, openingView } from '../designVersions';

const answer = (...pages: Array<{ id: string; title?: string; source?: string }>): Message => ({
    role: 'assistant',
    content: '',
    toolTrace: pages.map((page, index) => ({
        type: 'tool_result',
        tool: page.source ? 'design_update' : 'design_create',
        call_id: `c${index}`,
        simulation: { id: page.id, title: page.title ?? '', size: 1, ...(page.source ? { source: page.source } : {}) },
    })),
});

describe('the designs of a conversation', () => {
    it('lines the versions of a design up by what each was made from', () => {
        const designs = collectDesigns([
            answer({ id: 'a1', title: 'LP' }),
            { role: 'user', content: '直して' },
            answer({ id: 'a2', title: 'LP 2', source: 'a1' }),
            answer({ id: 'b1', title: 'スライド' }),
            answer({ id: 'a3', source: 'a2' }),
        ]);
        expect(designs.map((design) => design.id)).toEqual(['a1', 'b1']);
        expect(designs[0].versions.map((version) => [version.id, version.number])).toEqual([['a1', 1], ['a2', 2], ['a3', 3]]);
        expect(designs[0].title).toBe('LP 2');
        expect(designs[1].versions).toHaveLength(1);
    });

    it('puts the design changed last first, and a version of a page not in the thread on its own', () => {
        const designs = collectDesigns([
            answer({ id: 'a1' }),
            answer({ id: 'b1' }),
            answer({ id: 'a2', source: 'a1' }),
            answer({ id: 'c2', source: 'gone' }),
        ]);
        expect(designs.map((design) => design.id)).toEqual(['c2', 'a1', 'b1']);
    });

    it('reads a version a sub-task made, and counts a page once', () => {
        const nested: Message = {
            role: 'assistant',
            content: '',
            toolTrace: [{ type: 'subagent', tool: 'task', call_id: 't', children: answer({ id: 'x1' }).toolTrace }],
        };
        const designs = collectDesigns([nested, answer({ id: 'x1' })]);
        expect(designs).toHaveLength(1);
        expect(designs[0].versions).toHaveLength(1);
    });
});

describe('what a design is made as', () => {
    it('is a design when the design tools made it, a simulation when the simulation tools did, and its first version says (design-scripts-run-2026-12-09.md)', () => {
        const made = (tool: string, id: string, source?: string): Message => ({
            role: 'assistant',
            content: '',
            toolTrace: [{ type: 'tool_result', tool, call_id: id, simulation: { id, title: '', size: 1, ...(source ? { source } : {}) } }],
        });
        const designs = collectDesigns([
            made('design_create', 'd1'),
            made('create_simulation', 's1'),
            // A version kept on the design area of a simulation stays with its simulation.
            made('canvas_edit', 's2', 's1'),
            made('design_update', 'd2', 'd1'),
        ]);
        expect(designs.map((design) => [design.id, design.kind])).toEqual([['d1', 'design'], ['s1', 'simulation']]);
        expect(designs[0].versions.map((version) => version.kind)).toEqual(['design', 'design']);
    });

    it('opens a design running, and an old conversation\'s simulation without its scripts (chat-simulation-tool-removed-2026-12-11.md)', () => {
        const made = (tool: string, id: string, source?: string): Message => ({
            role: 'assistant',
            content: '',
            toolTrace: [{ type: 'tool_result', tool, call_id: id, simulation: { id, title: '', size: 1, ...(source ? { source } : {}) } }],
        });
        // The tools that made simulations are gone; the pages they left are still simulations.
        const designs = collectDesigns([made('create_simulation', 's1'), made('update_simulation', 's2', 's1'), made('design_create', 'd1')]);
        expect(designs.map((design) => [design.id, design.kind, openingView(design.kind, true)])).toEqual([['d1', 'design', 'run'], ['s1', 'simulation', 'canvas']]);
        // Where the app has no frame to run a page in, nothing opens running.
        expect(openingView('design', false)).toBe('canvas');
        expect(openingView(undefined, true)).toBe('canvas');
    });
});
