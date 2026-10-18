// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { pickEditorPreview } from '../editorPreviews';

// architecture-review-editor-previews-2026-10-18.md: the previews beside the
// editor are a table, first match wins.
const pick = (filename: string, value = '', language = 'plaintext', fileUuid?: string) =>
    pickEditorPreview({ filename, extension: filename.split('.').pop()?.toLowerCase() ?? '', value, language, fileUuid })?.id ?? null;

describe('pickEditorPreview', () => {
    it('goes by the name first', () => {
        expect(pick('page.html')).toBe('html');
        expect(pick('notes.md')).toBe('markdown');
        expect(pick('App.tsx', '', 'typescript')).toBe('tsx');
        expect(pick('flow.mmd')).toBe('mermaid');
        expect(pick('subs.srt')).toBe('subtitle');
        expect(pick('settings.json5', '{a: 1}')).toBe('json5');
    });

    it('lets the name win over what the text looks like', () => {
        expect(pick('table.csv', '[1, 2]')).toBe('csv');
        expect(pick('page.html', '{"a": 1}')).toBe('html');
    });

    it('looks at the text when the name says nothing', () => {
        expect(pick('answer.txt', '{"a": [1, 2]}')).toBe('json');
        expect(pick('feed.txt', '<?xml version="1.0"?><rss><item/></rss>')).toBe('xml');
        expect(pick('Player.prefab', '%YAML 1.1\n--- !u!1 &100\nGameObject: {}\n')).toBe('unity');
        expect(pick('scores.txt', 'name,score\nalice,10\nbob,12\ncarol,9\n')).toBe('csv-content');
    });

    it('draws a model\'s text form only for a file it can read', () => {
        expect(pick('graph.pbtxt', 'node {}', 'plaintext', 'uuid')).toBe('model');
        expect(pick('graph.pbtxt', 'node {}')).toBeNull();
    });

    it('leaves plain text to the editor alone', () => {
        expect(pick('readme.txt', 'just some words')).toBeNull();
        expect(pick('main.rs', 'fn main() {}', 'rust')).toBeNull();
    });
});
