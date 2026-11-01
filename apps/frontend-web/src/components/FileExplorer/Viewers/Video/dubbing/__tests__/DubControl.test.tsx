// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DubState } from '../dubSession';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'ja' } }) }));
vi.mock('@rag-system/ui-kit/shortcuts', () => ({ ShortcutModalScope: () => null }));
let speech = { available: true, voices: [{ id: 'jf_alpha', name: 'alpha', lang: 'ja' }] };
vi.mock('../../../../../../hooks/useRagSpeech', () => ({ useRagSpeech: () => speech }));
vi.mock('@rag-system/ui-kit/speech/useSpeech', () => ({ pickVoice: () => 'jf_alpha' }));

const { default: DubControl } = await import('../DubControl');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;

beforeEach(() => {
    speech = { available: true, voices: [{ id: 'jf_alpha', name: 'alpha', lang: 'ja' }] };
    host = document.createElement('div');
    root = createRoot(host);
});

afterEach(() => {
    act(() => root.unmount());
});

const state = (phase: DubState['phase']): DubState => ({ phase, failure: null, segments: 0, ready: 0, cues: 0, lines: 0, spoken: [] });

const draw = (offered: boolean, phase: DubState['phase'] = 'idle') => {
    const dub = { state: state(phase), lang: null, start: vi.fn(), stop: vi.fn() };
    act(() => root.render(<DubControl dub={dub} offered={offered} />));
    return host.querySelector('button[aria-label="preview.dub.title"]');
};

// ai-feature-availability-2026-10-27.md: the dub takes the separation, the
// speech and the translation; one missing, and there is no button.
describe('DubControl', () => {
    it('is there while every engine the dub takes answers', () => {
        expect(draw(true)).not.toBeNull();
    });

    it('is not there when the server cannot make a dub, or there is no voice', () => {
        expect(draw(false)).toBeNull();
        speech = { available: false, voices: [] };
        expect(draw(true)).toBeNull();
    });

    it('stays while a dub is going, so that it can be stopped', () => {
        expect(draw(false, 'on')).not.toBeNull();
    });
});
