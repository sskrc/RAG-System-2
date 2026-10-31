import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import UsageAssignments from '../UsageAssignments';
import { SERVICE_KINDS } from '../kinds';
import type { BackendRow } from '../kinds';
import type { AiAssignments, ModelBundle } from '../../../../types/settings.generated';

const rows: BackendRow[] = [
    { service: 'ollama', url: 'http://127.0.0.1:11434', group: 'gpu1', model: 'a', id: 'a' },
    { service: 'ollama', url: 'http://127.0.0.1:11434', group: 'gpu1', model: 'b', id: 'b' },
    { service: 'image-gen', url: 'http://192.168.5.4:9001', group: 'remote1', id: 'g' },
];

const render = (assignments: AiAssignments, table: BackendRow[] = rows, bundles: ModelBundle[] = []) =>
    renderToStaticMarkup(
        <UsageAssignments rows={table} bundles={bundles} assignments={assignments} kinds={SERVICE_KINDS} defaultCaptionRows={undefined}
            statusOf={() => undefined} disabled={false} onAssignments={() => undefined} />,
    );

/** The closed field of a use: what it shows as chosen. */
const shown = (html: string, purpose: string): string | undefined =>
    html.match(new RegExp(`id="ai-usage-${purpose}"[\\s\\S]*?ui-text-ellipsis">([^<]*)<`))?.[1];

describe('UsageAssignments', () => {
    // ai-purpose-assignments-2026-10-26.md: the three uses, one dropdown
    // each; the rest is not assigned. The chat takes one row
    // (ai-chat-default-single-2026-10-26.md), the others several.
    it('lists the three uses, the chat one row and the others several', () => {
        const html = render({});
        expect(html.match(/role="combobox"/g)).toHaveLength(3);
        expect(html).not.toContain('<input type="checkbox"');
        for (const gone of ['speech', 'separation', 'image_generation', 'music_generation']) {
            expect(html).not.toContain(`ai-usage-${gone}`);
        }
    });

    it('shows one row by default and every assigned row', () => {
        const defaults = render({});
        expect(shown(defaults, 'chat')).toBe('a');
        expect(shown(defaults, 'caption')).toBe('a');
        expect(shown(defaults, 'subtitle_translation')).toBe('settings.aiBackends.purposes.subtitle_translation.sameAsChat');
        const several = render({ chat: 'b', caption: [], subtitle_translation: ['b', 'a'] });
        expect(shown(several, 'chat')).toBe('b');
        expect(shown(several, 'caption')).toBe('settings.aiBackends.purposes.unused');
        expect(shown(several, 'subtitle_translation')).toBe('a、b');
    });

    it('says so when no LLM row can serve', () => {
        const html = render({}, [rows[2]]);
        expect(html.match(/settings\.aiBackends\.purposes\.noRows/g)).toHaveLength(3);
    });

    // ai-router-2026-11-01.md F5: the chat's default may be a bundle; the
    // captions and the subtitles still list rows only.
    it('shows a bundle as the chat default, and lists it after the rows', () => {
        const bundles: ModelBundle[] = [{ id: 'ab', label: 'A と B', members: ['a', 'b'] }];
        const html = render({ chat: 'ab' }, rows, bundles);
        expect(shown(html, 'chat')).toBe('A と B');
        expect(shown(html, 'caption')).toBe('a');
        expect(shown(render({ chat: 'b' }, rows, bundles), 'chat')).toBe('b');
    });
});
