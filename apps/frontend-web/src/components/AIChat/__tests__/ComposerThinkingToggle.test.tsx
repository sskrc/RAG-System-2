import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import ComposerThinkingToggle from '../ComposerThinkingToggle';
import type { ThinkingLevel } from '../../../types/settings.generated';

const render = (switchable: boolean, on: boolean, disabled = false, levels: ThinkingLevel[] = []) =>
    renderToStaticMarkup(
        <ComposerThinkingToggle
            thinking={{ switchable, on, toggle: () => undefined, levels, level: null, selectLevel: () => undefined }}
            disabled={disabled}
        />,
    );

describe('ComposerThinkingToggle', () => {
    it('draws nothing for a row that cannot be switched', () => {
        expect(render(false, true)).toBe('');
    });

    it('is a button that says whether it is pressed, with a name and a title', () => {
        const on = render(true, true);
        expect(on).toContain('aria-pressed="true"');
        expect(on).toContain('aria-label="chat.thinking.label"');
        expect(on).toContain('title="chat.thinking.onHint"');
        const off = render(true, false);
        expect(off).toContain('aria-pressed="false"');
        expect(off).toContain('title="chat.thinking.offHint"');
        expect(render(true, true, true)).toContain('disabled');
    });

    // T (10-24): the depth the admin offered, beside the switch or alone.
    it('draws the depth control only where the admin offered a depth', () => {
        expect(render(true, true, false, ['low', 'high'])).toContain('aria-label="chat.thinking.level"');
        expect(render(false, true, false, ['medium'])).toContain('aria-label="chat.thinking.level"');
        expect(render(false, true, false, ['medium'])).not.toContain('aria-pressed');
        expect(render(true, true)).not.toContain('chat.thinking.level"');
        expect(render(true, false, false, ['low'])).not.toContain('chat.thinking.level"');
    });
});
