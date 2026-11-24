// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import AnswerSources from '../AnswerSources';
import { ChatHostContext, type ChatHost } from '../chatHost';
import { sourceFiles, sourceHitsOf, SOURCE_EXCERPT_CHARS } from '../chatMessages';
import type { AppFile, SourceHit } from '../chatTypes';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, values?: { count?: number }) => (values?.count === undefined ? key : `${key}:${values.count}`), i18n: { language: 'ja' } }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;

beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});

afterEach(() => {
    act(() => root.unmount());
    host.remove();
});

/** Two hits in the minutes, one in the plan; a row whose file is gone. */
const rows = [
    { id: '200', name: '議事録.txt', place: '/docs', source_key: 'm:3', label: '本文', excerpt: '決定事項は三つ', at: '12〜30 行目', line_start: 12 },
    { id: '201', name: '計画.pdf', source_key: 'p:0', label: 'OCR', excerpt: '予算' },
    { id: '200', name: '議事録.txt', place: '/docs', source_key: 'm:7', label: '本文', excerpt: '次回は来週' },
    { name: '消えた.txt', source_key: 'gone:0' },
];

describe('the hits an answer rests on', () => {
    it('are read one row a hit, and a row without the app\'s id is none', () => {
        const hits = sourceHitsOf(rows);
        expect(hits.map((hit) => hit.key)).toEqual(['m:3', 'p:0', 'm:7']);
        expect([hits[0].at, hits[1].at]).toEqual(['12〜30 行目', undefined]);
        expect(sourceHitsOf([{ id: '9', name: 'a' }])[0].key).toBe('file:9');
        const long = sourceHitsOf([{ id: '9', name: 'a', excerpt: 'あ'.repeat(SOURCE_EXCERPT_CHARS + 50) }])[0];
        expect(Array.from(long.excerpt ?? '')).toHaveLength(SOURCE_EXCERPT_CHARS + 1);
    });

    it('are drawn under their file, the files in the order they were found', () => {
        const files = sourceFiles(sourceHitsOf(rows));
        expect(files.map(({ file, hits }) => [file.id, hits.map((hit) => hit.key)])).toEqual([['200', ['m:3', 'm:7']], ['201', ['p:0']]]);
    });
});

describe('AnswerSources', () => {
    const draw = (items: SourceHit[], app: Partial<ChatHost>, onOpenPreview = vi.fn()) => {
        act(() => root.render(
            <ChatHostContext.Provider value={app as ChatHost}>
                <AnswerSources items={items} onOpenPreview={onOpenPreview} />
            </ChatHostContext.Provider>,
        ));
        return onOpenPreview;
    };

    it('says nothing when the answer rests on nothing', () => {
        draw([], {});
        expect(host.innerHTML).toBe('');
    });

    it('is the files\' names folded, and each hit\'s part and passage open', () => {
        const opened = draw(sourceHitsOf(rows), { FilePreview: () => null });
        const toggle = host.querySelector('button[aria-expanded]') as HTMLButtonElement;
        expect(toggle.getAttribute('aria-expanded')).toBe('false');
        expect(toggle.textContent).toContain('chat.sources.titleWithCount:2');
        expect(host.textContent).not.toContain('決定事項は三つ');
        const names = Array.from(host.querySelectorAll('button')).filter((button) => button !== toggle);
        expect(names.map((button) => button.textContent)).toEqual(['議事録.txt', '計画.pdf']);

        act(() => names[1].click());
        expect(opened).toHaveBeenCalledTimes(1);
        const [file, siblings] = opened.mock.calls[0] as [AppFile, AppFile[]];
        expect([file.id, siblings.map((sibling) => sibling.id)]).toEqual(['201', ['200', '201']]);

        act(() => toggle.click());
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
        const files = Array.from(host.querySelectorAll('ol > li'));
        expect(files.map((item) => Array.from(item.querySelectorAll('ul > li')).map((hit) => hit.textContent))).toEqual([
            ['本文12〜30 行目決定事項は三つ', '本文次回は来週'],
            ['OCR予算'],
        ]);
        expect(files[0].textContent).toContain('/docs');

        // A hit opens the file where it is: the viewer is handed the hit's own row.
        const hit = files[0].querySelector('ul > li button') as HTMLButtonElement;
        expect(hit.title).toBe('12〜30 行目');
        act(() => hit.click());
        const [opened_hit] = opened.mock.calls[1] as [AppFile, AppFile[]];
        expect([opened_hit.id, opened_hit.line_start, (opened_hit as SourceHit).key]).toEqual(['200', 12, 'm:3']);
    });

    it('opens nothing without the app\'s viewer, and shows the file in the app\'s list when it can', () => {
        const shown = vi.fn();
        draw(sourceHitsOf(rows), { showInApp: shown });
        const toggle = host.querySelector('button[aria-expanded]') as HTMLButtonElement;
        expect(Array.from(host.querySelectorAll('button')).filter((button) => button !== toggle)).toEqual([]);
        act(() => toggle.click());
        const show = host.querySelectorAll('button[aria-label="chat.presentedFiles.openInApp"]');
        expect(show).toHaveLength(2);
        act(() => (show[0] as HTMLButtonElement).click());
        expect(shown).toHaveBeenCalledWith(expect.objectContaining({ id: '200' }));
    });
});
