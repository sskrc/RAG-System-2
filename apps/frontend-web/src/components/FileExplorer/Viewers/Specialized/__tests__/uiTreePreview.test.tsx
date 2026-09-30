import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { UITreePreview } from '../UITreePreview';

// PA-275: every child was rendered at depth 0, so the whole tree opened at
// once instead of the first two levels.
describe('UITreePreview', () => {
    it('opens the first two levels only', () => {
        const qml = [
            'Window {',
            '    Rectangle {',
            '        Item {',
            '            Text {',
            '            }',
            '        }',
            '    }',
            '}',
        ].join('\n');
        const html = renderToStaticMarkup(<UITreePreview value={qml} filename="main.qml" />);
        expect(html).toContain('>Window<');
        expect(html).toContain('>Rectangle<');
        // Level 3 is shown, closed; what it holds is not rendered.
        expect(html).toContain('>Item<');
        expect(html).not.toContain('>Text<');
    });
});
