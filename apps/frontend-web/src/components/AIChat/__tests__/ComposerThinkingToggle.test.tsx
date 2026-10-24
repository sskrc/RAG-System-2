import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import ComposerThinkingToggle from '../ComposerThinkingToggle';

const render = (switchable: boolean, on: boolean, disabled = false) =>
    renderToStaticMarkup(<ComposerThinkingToggle thinking={{ switchable, on, toggle: () => undefined }} disabled={disabled} />);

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
});
