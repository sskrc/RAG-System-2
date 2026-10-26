import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import BackendRowCard from '../BackendRowCard';
import { parseModelIds } from '../modelIds';
import { SERVICE_KINDS, kindOf } from '../kinds';
import type { BackendRow } from '../kinds';
import type { AiBackendRowStatus } from '../rowStatus';

const render = (row: BackendRow, status?: AiBackendRowStatus) =>
    renderToStaticMarkup(
        <BackendRowCard
            idPrefix="r"
            row={row}
            kind={kindOf(SERVICE_KINDS, row.service)}
            status={status}
            live
            disabled={false}
            open
            onToggle={() => undefined}
            onRemove={() => undefined}
            onPatch={() => undefined}
            notices={[]}
            onUndo={() => undefined}
            serviceOptions={[]}
            groups={[{ name: row.group, members: [0] }]}
            describeGroup={() => ''}
            onServiceChange={() => undefined}
        />,
    );

const status = (patch: Partial<AiBackendRowStatus>): AiBackendRowStatus => ({
    id: 'a', service: 'ollama', reach: 'this_machine', liveness: 'up', loaded: true,
    auto: { images: true, context_length: 32768, thinking: 'toggle', thinking_wire: null },
    benchmark_default: true, ...patch,
});

describe('BackendRowCard', () => {
    // security-review-fixes-2026-10-06.md SR-25: each model row says whether its
    // reads wait for a click.
    it('offers the confirm-reads choice on model rows only', () => {
        const model = render({ service: 'ollama', url: 'http://100.119.12.1:11434', group: 'remote1', model: 'm', id: 'a' });
        expect(model).toContain('settings.aiBackends.fields.confirmReads');
        const whisper = render({ service: 'whisper', url: 'http://127.0.0.1:8604', group: 'gpu1', id: 'w' });
        expect(whisper).not.toContain('settings.aiBackends.fields.confirmReads');
    });

    it('shows the key field only on a service that takes one, and no temperature on anthropic', () => {
        const anthropic = render({ service: 'anthropic', url: 'https://api.anthropic.com', group: 'cloud', model: 'c', id: 'b' });
        expect(anthropic).toContain('settings.aiBackends.fields.apiKey');
        expect(anthropic).not.toContain('settings.aiBackends.fields.temperature');
        const ollama = render({ service: 'ollama', url: 'http://127.0.0.1:11434', group: 'gpu1', model: 'm', id: 'a' });
        expect(ollama).not.toContain('settings.aiBackends.fields.apiKey');
    });

    it('shows the server answer instead of a manual images field where the server decides', () => {
        const row: BackendRow = { service: 'openai', url: 'http://127.0.0.1:8080/v1', group: 'gpu1', model: 'm', id: 'a' };
        expect(render(row, status({}))).toContain('settings.aiBackends.images.answered');
        expect(render(row, status({ auto: { images: null, context_length: null, thinking: 'none', thinking_wire: null } }))).toContain('settings.aiBackends.images.hint');
    });

    it('warns about billing when a hosted API row is measured', () => {
        const row: BackendRow = { service: 'openai', url: 'https://api.openai.com/v1', group: 'cloud', model: 'g', id: 'c', benchmark: true };
        const hosted = status({ reach: 'hosted_api', benchmark_default: false });
        expect(render(row, hosted)).toContain('settings.aiBackends.benchmark.billing');
        expect(render({ ...row, benchmark: undefined }, hosted)).not.toContain('settings.aiBackends.benchmark.billing');
    });

    it('puts the benchmark switch on every kind of row', () => {
        for (const row of [
            { service: 'whisper', url: 'http://127.0.0.1:8604', group: 'gpu1', id: 'w' },
            { service: 'image-gen', url: 'http://192.168.5.4:9001', group: 'remote1', id: 'g' },
        ] as BackendRow[]) {
            expect(render(row)).toContain('settings.aiBackends.fields.benchmark');
        }
    });

    it('hides the depth when the row does not think', () => {
        const row: BackendRow = { service: 'ollama', url: 'http://127.0.0.1:11434', group: 'gpu1', model: 'm', id: 'a', thinking: 'none' };
        expect(render(row, status({}))).not.toContain('settings.aiBackends.fields.thinkingLevel');
        expect(render({ ...row, thinking: 'always' }, status({}))).toContain('settings.aiBackends.fields.thinkingLevel');
    });

    it('shows each generator only the limits its service takes', () => {
        const image = render({ service: 'image-gen', url: 'http://192.168.5.4:9001', group: 'remote1', id: 'g', max_images: 6, license_note: 'FLUX.2 [klein] 4B' });
        expect(image).toContain('settings.aiBackends.fields.maxImages');
        expect(image).toContain('settings.aiBackends.fields.maxImageSide');
        expect(image).toContain('value="FLUX.2 [klein] 4B"');
        expect(image).not.toContain('settings.aiBackends.fields.maxDuration');
        const music = render({ service: 'music-gen', url: 'http://192.168.5.4:9000', group: 'remote1', id: 'm' });
        expect(music).toContain('settings.aiBackends.fields.maxDuration');
        expect(music).not.toContain('settings.aiBackends.fields.maxImages');
        expect(render({ service: 'whisper', url: 'http://127.0.0.1:8604', group: 'gpu1', id: 'w' })).not.toContain('settings.aiBackends.blocks.limits');
    });

    it('gives a separation row its allowed models, and no other row', () => {
        const row: BackendRow = { service: 'separator', url: 'http://127.0.0.1:8606', group: 'gpu1', id: 's', allowed_models: ['UVR-MDX-NET-Inst_HQ_3', 'htdemucs'] };
        const html = render(row);
        expect(html).toContain('settings.aiBackends.fields.allowedModels');
        expect(html).toContain('value="UVR-MDX-NET-Inst_HQ_3, htdemucs"');
        expect(html).not.toContain('settings.aiBackends.fields.maxImages');
        expect(render({ service: 'kokoro', url: 'http://127.0.0.1:8605', group: 'gpu1', id: 'k' })).not.toContain('settings.aiBackends.fields.allowedModels');
        expect(parseModelIds(' a, b  c,,a、d ')).toEqual(['a', 'b', 'c', 'd']);
    });

    // Judgement 3 of the security review: a row's url that is a public address gets the internal token
    // (every family but the LLMs, open-research-priority-fixes-2026-10-26.md).
    it('warns when a row that carries the internal token points at a public address, and not otherwise', () => {
        const row: BackendRow = { service: 'image-gen', url: 'https://gen.example.org', group: 'remote1', id: 'g' };
        expect(render(row, status({ reach: 'hosted_api', service: 'image-gen' }))).toContain('settings.aiBackends.url.publicWarning');
        expect(render(row, status({ reach: 'other_node', service: 'image-gen' }))).not.toContain('settings.aiBackends.url.publicWarning');
        for (const service of ['kokoro', 'separator', 'clip', 'whisper', 'music-gen']) {
            const other: BackendRow = { service, url: 'https://engine.example.org', group: 'remote1', id: 'o' };
            expect(render(other, status({ reach: 'hosted_api', service }))).toContain('settings.aiBackends.url.publicWarning');
        }
        const llm: BackendRow = { service: 'openai', url: 'https://api.openai.com/v1', group: 'cloud', model: 'g', id: 'c' };
        expect(render(llm, status({ reach: 'hosted_api' }))).not.toContain('settings.aiBackends.url.publicWarning');
    });

    // T (10-24): the admin ticks the depths users may choose, on a model row that thinks.
    it('offers the depths users may choose on a model row, not on a row that never thinks', () => {
        const model = render({ service: 'ollama', url: 'http://127.0.0.1:11434', group: 'gpu1', model: 'm', id: 'a', thinking_levels: ['low', 'high'] });
        expect(model).toContain('settings.aiBackends.fields.thinkingLevels');
        const group = /aria-label="settings.aiBackends.fields.thinkingLevels">(.*?)<\/div>/.exec(model)?.[1] ?? '';
        expect(group.match(/checked=""/g)).toHaveLength(2);
        expect(group).toContain('low');
        const none = render({ service: 'ollama', url: 'http://127.0.0.1:11434', group: 'gpu1', model: 'm', id: 'a', thinking: 'none' });
        expect(none).not.toContain('settings.aiBackends.fields.thinkingLevels');
        const whisper = render({ service: 'whisper', url: 'http://127.0.0.1:8604', group: 'gpu1', id: 'w' });
        expect(whisper).not.toContain('settings.aiBackends.fields.thinkingLevels');
    });

    // thinking-levels-all-2026-10-24.md: each family offers the depths its API takes, and
    // a row whose way of sending has no depth offers none.
    it('offers each family the depths its API takes', () => {
        const depths = (row: BackendRow) => {
            const html = render(row, status({ service: row.service }));
            const group = /aria-label="settings.aiBackends.fields.thinkingLevels">(.*?)<\/div>/.exec(html)?.[1] ?? '';
            return Array.from(group.matchAll(/<span>([a-z]+)<\/span>/g), (match) => match[1]);
        };
        expect(depths({ service: 'ollama', url: 'http://127.0.0.1:11434', group: 'gpu1', model: 'm', id: 'a' })).toEqual(['low', 'medium', 'high']);
        expect(depths({ service: 'openai', url: 'https://api.openai.com/v1', group: 'cloud', model: 'g', id: 'b', thinking: 'toggle' }))
            .toEqual(['minimal', 'low', 'medium', 'high', 'xhigh']);
        expect(depths({ service: 'anthropic', url: 'https://api.anthropic.com', group: 'cloud', model: 'c', id: 'c', thinking: 'always' }))
            .toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
        expect(depths({ service: 'openai', url: 'http://127.0.0.1:8080/v1', group: 'gpu1', model: 'q', id: 'd', thinking: 'toggle', thinking_wire: 'chat_template_kwargs' })).toEqual([]);
    });
});
