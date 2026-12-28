// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { tweakControlsOf, withTextEdits, withTweaks, withChanges } from '../designEdits';

const page = `<!doctype html><html><head><style>:root { --accent: #2563eb; --space: 16px; }</style>
<script type="application/json" id="design-tweaks">[
 {"var": "--accent", "label": "差し色", "type": "color", "options": ["#2563eb", "#0f766e", "red;}body{x"]},
 {"var": "--space", "label": "余白", "type": "range", "min": 8, "max": 48, "step": 4, "unit": "px"},
 {"var": "bad", "type": "range", "min": 0, "max": 1},
 {"var": "--one", "type": "color", "options": ["#000"]}
]</script>
<script>document.querySelector('button').onclick = () => {};</script>
</head><body><section data-design-id="hero"><h1>古い見出し</h1><p>説明 <b>太字</b></p><button>申し込む</button></section></body></html>`;

describe('the canvas changes put back into the page', () => {
    it('makes each edit on the page itself, which keeps its scripts', () => {
        const { html, missed } = withTextEdits(page, [
            { selector: 'section[data-design-id="hero"] > h1', before: '古い見出し', after: '新しい見出し' },
            { selector: 'section[data-design-id="hero"] > p', before: '説明 太字', after: 'x' },
            { selector: 'section[data-design-id="hero"] > button', before: '別の文字', after: 'y' },
            { selector: 'main > h2', before: 'a', after: 'b' },
        ]);
        expect(html).toContain('<h1>新しい見出し</h1>');
        expect(html).toContain("document.querySelector('button').onclick");
        expect(html).toContain('<b>太字</b>');
        expect(missed.map((edit) => edit.selector)).toEqual([
            'section[data-design-id="hero"] > p',
            'section[data-design-id="hero"] > button',
            'main > h2',
        ]);
    });

    it('sets the variables in one rule that the next time replaces', () => {
        const once = withTweaks(page, { '--accent': '#0f766e', '--space': '24px', 'color': 'red', '--x': 'a;}' });
        expect(once).toContain(':root { --accent: #0f766e; --space: 24px; }');
        const twice = withTweaks(once, { '--space': '32px' });
        expect(twice.match(/data-design-tweaks/g)).toHaveLength(1);
        expect(twice).toContain(':root { --space: 32px; }');
    });

    it('reads only the controls that make sense', () => {
        expect(tweakControlsOf(page)).toEqual([
            { name: '--accent', label: '差し色', kind: 'choice', options: ['#2563eb', '#0f766e'] },
            { name: '--space', label: '余白', kind: 'range', min: 8, max: 48, step: 4, unit: 'px' },
        ]);
        expect(tweakControlsOf('<p>none</p>')).toEqual([]);
        expect(tweakControlsOf('<script type="application/json" id="design-tweaks">{oops</script>')).toEqual([]);
    });
});

describe('withChanges (feature-gaps-2026-12-28.md)', () => {
    it('is the page itself while nothing changed, and has the edits and the tweaks otherwise', () => {
        const page = '<p>a</p>';
        expect(withChanges(page, [], {}).html).toBe(page);
        const { html, missed } = withChanges(page, [{ selector: 'p', before: 'a', after: 'b' }, { selector: 'h1', before: 'x', after: 'y' }], { '--gap': '4px' });
        expect(html).toContain('<p>b</p>');
        expect(html).toContain('--gap: 4px');
        expect(missed).toHaveLength(1);
    });
});
