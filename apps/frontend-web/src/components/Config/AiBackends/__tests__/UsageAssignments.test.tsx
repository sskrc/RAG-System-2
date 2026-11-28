import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import UsageAssignments from '../UsageAssignments';
import type { AiAssignments } from '../../../../types/settings.generated';
import type { AiBackendsReport, AssignableModel } from '../../../../types/api.generated';

const row = (id: string, patch: Partial<AssignableModel> = {}): AssignableModel => ({
    id, label: id.toUpperCase(), state: 'up', external: false, model: `${id}-model`, purposes: ['chat', 'caption', 'subtitle_translation', 'prompt_suggestion'], ...patch,
});

const models: AssignableModel[] = [
    row('a'),
    row('b'),
    row('blind', { images: false, purposes: ['chat', 'subtitle_translation', 'prompt_suggestion'] }),
    row('pair', { label: 'A と B', model: undefined }),
];

const report = (patch: Partial<AiBackendsReport> = {}): AiBackendsReport => ({
    purposes: [
        { purpose: 'chat', models: ['a'], assigned: false },
        { purpose: 'caption', models: ['a'], assigned: false },
        { purpose: 'subtitle_translation', models: ['a'], assigned: false },
        { purpose: 'prompt_suggestion', models: ['a'], assigned: false },
    ],
    models,
    pinned: [],
    router: { configured: true, reach: 'up', services: [] },
    ...patch,
});

const render = (assignments: AiAssignments, shown: AiBackendsReport | null = report()) =>
    renderToStaticMarkup(<UsageAssignments report={shown ?? undefined} assignments={assignments} disabled={false} onAssignments={() => undefined} />);

/** The closed field of a use: what it shows as chosen. */
const shown = (html: string, purpose: string): string | undefined =>
    html.match(new RegExp(`id="ai-usage-${purpose}"[\\s\\S]*?ui-text-ellipsis">([^<]*)<`))?.[1];

describe('UsageAssignments', () => {
    // ai-purpose-assignments-2026-10-26.md: the uses, one dropdown each; the
    // rest is not assigned (the input suggestions came 2026-11-28).
    it('lists the four uses, and nothing else', () => {
        const html = render({});
        expect(html.match(/role="combobox"/g)).toHaveLength(4);
        expect(html).not.toContain('<input type="checkbox"');
        for (const gone of ['speech', 'separation', 'image_generation', 'music_generation']) {
            expect(html).not.toContain(`ai-usage-${gone}`);
        }
        expect(html).not.toContain('settings.aiBackends.purposes.away');
    });

    // assignments-on-router-models-2026-11-01.md: the ids are the router's.
    it('shows what the backend says each use goes to, and every saved model', () => {
        const defaults = render({});
        expect(shown(defaults, 'chat')).toBe('A');
        expect(shown(defaults, 'caption')).toBe('A');
        expect(shown(defaults, 'subtitle_translation')).toBe('settings.aiBackends.purposes.subtitle_translation.sameAsChat');
        expect(shown(defaults, 'prompt_suggestion')).toBe('A');
        const saved = render({ chat: 'b', caption: [], subtitle_translation: ['b', 'blind'], prompt_suggestion: [] });
        expect(shown(saved, 'chat')).toBe('B');
        expect(shown(saved, 'caption')).toBe('settings.aiBackends.purposes.unused');
        expect(shown(saved, 'prompt_suggestion')).toBe('settings.aiBackends.purposes.unused');
        expect(shown(saved, 'subtitle_translation')).toBe('B、BLIND');
    });

    it('shows a row the router names by its label alone, for every use that can take it', () => {
        const html = render({ chat: 'pair', caption: ['pair'], subtitle_translation: ['pair'] });
        for (const purpose of ['chat', 'caption', 'subtitle_translation']) expect(shown(html, purpose)).toBe('A と B');
    });

    it('shows a saved id the router does not list, and says the router is away', () => {
        const away = report({ models: [], router: { configured: true, reach: 'down', services: [] } });
        const html = render({ chat: 'old-row-id', caption: ['old-row-id'] }, away);
        expect(shown(html, 'chat')).toBe('old-row-id');
        expect(shown(html, 'caption')).toBe('old-row-id');
        expect(html).toContain('settings.aiBackends.purposes.away.unreachable');
        expect(render({ chat: 'old-row-id' }, null)).toContain('settings.aiBackends.purposes.away.unasked');
    });

    it('warns that a caption model on a hosted API bills each image', () => {
        const hosted = report({ models: [...models, row('api', { external: true })] });
        expect(render({ caption: ['api'] }, hosted)).toContain('settings.aiBackends.purposes.caption.hosted');
        expect(render({ caption: ['a'] }, hosted)).not.toContain('settings.aiBackends.purposes.caption.hosted');
    });
});
