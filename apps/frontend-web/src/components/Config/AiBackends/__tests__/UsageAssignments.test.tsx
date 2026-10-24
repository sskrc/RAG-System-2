import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import UsageAssignments from '../UsageAssignments';
import { SERVICE_KINDS } from '../kinds';
import type { BackendRow } from '../kinds';
import type { AiAssignments } from '../../../../types/settings.generated';

const rows: BackendRow[] = [
    { service: 'ollama', url: 'http://127.0.0.1:11434', group: 'gpu1', model: 'a', id: 'a' },
    { service: 'ollama', url: 'http://127.0.0.1:11434', group: 'gpu1', model: 'b', id: 'b' },
    { service: 'image-gen', url: 'http://192.168.5.4:9001', group: 'remote1', id: 'g' },
];

const render = (assignments: AiAssignments) =>
    renderToStaticMarkup(
        <UsageAssignments rows={rows} assignments={assignments} kinds={SERVICE_KINDS} defaultCaptionRows={undefined}
            statusOf={() => undefined} disabled={false} onAssignments={() => undefined} />,
    );

describe('UsageAssignments', () => {
    // chat-features-2026-10-22.md W1: the chat's default and the captions are
    // the assignments, not flags on the rows.
    it('shows the assigned chat row and caption rows', () => {
        const html = render({ chat: 'b', caption: ['a'] });
        const boxes = html.match(/<input type="checkbox"[^>]*>(?=[^<]*(?:<span|a|b))/g) ?? [];
        expect(boxes.map((box) => box.includes('checked'))).toEqual([true, false]);
        expect(html).toMatch(/ai-usage-chat[\s\S]*?>b</);
    });

    it('offers each use only the rows that can do it', () => {
        const html = render({});
        // The generator is the only row for image generation; nothing can speak or separate.
        expect(html).toContain('settings.aiBackends.purposes.noRows');
        expect(html.match(/settings\.aiBackends\.purposes\.noRows/g)).toHaveLength(3);
    });
});
