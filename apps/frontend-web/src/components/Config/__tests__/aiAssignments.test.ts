import { describe, expect, it } from 'vitest';
import { assignChat, assignModels, chatChoice, choicesFor, routerAway, switchableChoice, translationChoice } from '../aiAssignments';
import type { AiBackendsReport, AssignableModel } from '../../../types/api.generated';

const model = (id: string, patch: Partial<AssignableModel> = {}): AssignableModel => ({
    id, label: id.toUpperCase(), state: 'up', external: false, model: `${id}-model`, purposes: ['chat', 'caption', 'subtitle_translation', 'prompt_suggestion'], ...patch,
});

const models: AssignableModel[] = [
    model('a'),
    model('blind', { images: false, purposes: ['chat', 'subtitle_translation', 'prompt_suggestion'] }),
    model('pair', { model: undefined }),
];

const report = (patch: Partial<AiBackendsReport> = {}): AiBackendsReport => ({
    purposes: [
        { purpose: 'chat', models: ['pair'], assigned: false },
        { purpose: 'caption', models: ['a'], assigned: false },
        { purpose: 'subtitle_translation', models: ['a'], assigned: false },
        { purpose: 'prompt_suggestion', models: ['a'], assigned: false },
    ],
    models,
    pinned: [],
    router: { configured: true, reach: 'up', services: [] },
    ...patch,
});

// The backend decides what a use falls back to (`PurposeRows`); the form shows it and writes a choice back.
describe('aiAssignments', () => {
    it('shows the saved choice, else what the backend says the use goes to', () => {
        expect(chatChoice(report(), {})).toBe('pair');
        expect(chatChoice(report(), { chat: 'a' })).toBe('a');
        expect(chatChoice(undefined, {})).toBeUndefined();
        expect(switchableChoice(report(), {}, 'caption')).toEqual(['a']);
        expect(switchableChoice(report(), { caption: [] }, 'caption')).toEqual([]);
        expect(switchableChoice(report(), { caption: ['pair', 'a'] }, 'caption')).toEqual(['pair', 'a']);
        expect(switchableChoice(undefined, {}, 'caption')).toEqual([]);
        expect(switchableChoice(report(), {}, 'prompt_suggestion')).toEqual(['a']);
        expect(switchableChoice(report(), { prompt_suggestion: [] }, 'prompt_suggestion')).toEqual([]);
        expect(translationChoice({})).toBeNull();
        expect(translationChoice({ subtitle_translation: [] })).toBeNull();
        expect(translationChoice({ subtitle_translation: ['blind'] })).toEqual(['blind']);
    });

    it('offers the models that can serve the use, and a saved id the router does not list', () => {
        const ids = (purpose: 'chat' | 'caption' | 'subtitle_translation', saved = {}) => choicesFor(models, saved, purpose).map((choice) => choice.id);
        expect(ids('chat')).toEqual(['a', 'blind', 'pair']);
        expect(ids('caption')).toEqual(['a', 'pair']);
        expect(ids('subtitle_translation')).toEqual(['a', 'blind', 'pair']);
        // An old row id: shown, with no entry of the router's behind it.
        const stale = choicesFor(models, { caption: ['a', 'old-row-id'] }, 'caption');
        expect(stale.map((choice) => [choice.id, choice.model?.id])).toEqual([['a', 'a'], ['pair', 'pair'], ['old-row-id', undefined]]);
        expect(choicesFor([], { chat: 'kept' }, 'chat').map((choice) => choice.id)).toEqual(['kept']);
    });

    it('writes the models of a use, and the default back as nothing', () => {
        expect(assignChat({ caption: ['a'] }, 'pair')).toEqual({ chat: 'pair', caption: ['a'] });
        expect(assignModels({ chat: 'a', caption: ['a'] }, 'caption', [])).toEqual({ chat: 'a', caption: [] });
        expect(assignModels({ chat: 'a', subtitle_translation: ['pair'] }, 'subtitle_translation', null)).toEqual({ chat: 'a' });
    });

    it('says why the models cannot be listed', () => {
        expect(routerAway(report())).toBeNull();
        expect(routerAway(undefined)).toBe('unasked');
        expect(routerAway(report({ router: { configured: false, reach: 'disabled', services: [] } }))).toBe('not_set');
        expect(routerAway(report({ router: { configured: true, reach: 'down', services: [] } }))).toBe('unreachable');
        expect(routerAway(report({ models: [] }))).toBe('no_models');
    });
});
