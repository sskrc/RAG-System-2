import { describe, expect, it } from 'vitest';
import type { Message } from '../chatTypes';
import { pendingHandoff } from '../browserScreens';

const card = (id: string, status?: 'pending' | 'executed' | 'rejected') => ({
    tool: 'browser_handoff',
    call_id: id,
    operation_status: status,
    pending_operation: { operation_id: id, kind: 'browser_handoff', preview: { summary: `ブラウザで次の操作をしてください: ${id}` } },
});

const message = (traces: unknown[]): Message => ({ id: String(Math.random()), role: 'assistant', content: '', toolTrace: traces } as unknown as Message);

describe('the hand-off the model asked of the user', () => {
    it('is the newest card that still waits', () => {
        const found = pendingHandoff([message([card('old', 'executed')]), message([{ tool: 'browser_click' }, card('new')])]);
        expect(found?.operation.operation_id).toBe('new');
        expect(found?.summary).toContain('new');
    });

    it('is none once answered, and none for another kind of card', () => {
        expect(pendingHandoff([message([card('a', 'executed')]), message([card('b', 'rejected')])])).toBeNull();
        expect(pendingHandoff([message([{ tool: 'browser_click', pending_operation: { kind: 'browser_click' } }])])).toBeNull();
    });
});
