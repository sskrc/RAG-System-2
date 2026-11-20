import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CHAT_TOOLS } from '../../types/chatTools.generated';
import { elementResources } from '../../elementLocales';
import { resources } from '../index';

/**
 * The chat's bundle answers every key the chat asks for, in both languages, so
 * an app that adds it to i18next shows no raw key in the chat, and the chat
 * asks for nothing the app might say differently: its words are `chat.*` and
 * `media.blocked.*`. (The app's own test reads the same sources against its
 * catalog and the bundle together.) A key the chat asks for with a name built
 * at run time (`chat.tools.${tool}`) is not read whole: the tree up to the
 * built part must exist, and its children are the chat's.
 */

const SRC = fileURLToPath(new URL('../..', import.meta.url));

const sources = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === '__tests__' || entry.name === 'locales' || entry.name === 'testing' ? [] : sources(path);
        return /\.tsx?$/.test(entry.name) ? [path] : [];
    });

const KEY = /(?:\bt\(\s*|(?:titleKey|labelKey):\s*)(['"])([A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_-]+)+)\1/g;

/** A name built at run time: the text before the first `${`. */
const BUILT = /(?:\bt\(\s*)`([A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_-]+)*)\.\$\{/g;

/** The words an app writes for itself: the chat does not ask for them (`common.*`, `preview.*`, `jobs.*`, `externalServices.*`, `shortcuts.*`). */
const APP_WORDS = /^(common|preview|jobs|externalServices|shortcuts)\./;

const has = (tree: unknown, key: string): boolean => {
    let node = tree as Record<string, unknown> | string | undefined;
    for (const part of key.split('.')) {
        if (node === undefined || typeof node === 'string') return false;
        node = node[part] as Record<string, unknown> | string | undefined;
    }
    return node !== undefined;
};

const leaves = (tree: unknown, prefix = ''): string[] =>
    typeof tree === 'string'
        ? [prefix]
        : Object.entries(tree as Record<string, unknown>).flatMap(([key, child]) => leaves(child, prefix ? `${prefix}.${key}` : key));

describe('the chat translations', () => {
    const asked = sources(SRC).flatMap((path) => [...readFileSync(path, 'utf8').matchAll(KEY)].map((match) => match[2]));

    it('read the keys the components ask for', () => {
        expect(asked.length).toBeGreaterThan(150);
    });

    it('define each of them in both languages', () => {
        const missing = [...new Set(asked)].flatMap((key) => (['en', 'ja'] as const).filter((language) => !has(resources[language], key)).map((language) => `${key} (${language})`));
        expect(missing).toEqual([]);
    });

    it('ask for nothing outside chat.* and media.blocked.*, so the words of the app (common.*, preview.*, jobs.*, externalServices.*) are never the chat\'s', () => {
        expect([...new Set(asked)].filter((key) => APP_WORDS.test(key) || !/^(chat|media\.blocked)\./.test(key))).toEqual([]);
        expect(Object.keys(resources.en).sort()).toEqual(['chat', 'media']);
        expect(Object.keys(resources.ja).sort()).toEqual(['chat', 'media']);
    });

    it('have the tree for each name built at run time', () => {
        const built = sources(SRC).flatMap((path) => [...readFileSync(path, 'utf8').matchAll(BUILT)].map((match) => match[1]));
        expect(built.length).toBeGreaterThan(5);
        const missing = [...new Set(built)].flatMap((prefix) =>
            (['en', 'ja'] as const).filter((language) => !has(resources[language], prefix) || leaves(prefix.split('.').reduce<unknown>((tree, part) => (tree as Record<string, unknown>)[part], resources[language])).length === 0).map((language) => `${prefix} (${language})`),
        );
        expect(missing).toEqual([]);
    });

    // `<ai-chat>` starts its own i18next with the chat's trees alone, so the
    // words of the player and of a job's end (`mute`, `cancelled`) are said
    // there as well as in an app that adds the trees to its own.
    it('are the whole of what <ai-chat> says', () => {
        expect(elementResources.en.translation).toBe(resources.en);
        expect(elementResources.ja.translation).toBe(resources.ja);
        for (const key of ['chat.ui.media.mute', 'chat.ui.media.unmute', 'chat.ui.media.seekPosition', 'chat.progress.cancelled']) {
            for (const language of ['en', 'ja'] as const) expect(has(elementResources[language].translation, key)).toBe(true);
        }
    });

    it('have the same keys in both languages', () => {
        expect(leaves(resources.en).sort()).toEqual(leaves(resources.ja).sort());
    });

    // "What it can do" tells of a tool by `chat.capabilities.tools.<name>`, a key
    // made from the name, so the check of `t()` calls above cannot see a tool
    // added to the table. `tool_search` is the model's, never told of.
    it('have a sentence in "what it can do" for every tool of the chat but tool_search', () => {
        const missing = Object.keys(CHAT_TOOLS).filter((tool) => tool !== 'tool_search').flatMap((tool) =>
            (['en', 'ja'] as const).filter((language) => !has(resources[language], `chat.capabilities.tools.${tool}`)).map((language) => `${tool} (${language})`),
        );
        expect(missing).toEqual([]);
    });

    // The chat is for any app, so its words name no other app's tool or place
    // (chat-product-split-2026-11-07.md G1). The words an app has for its own
    // are the app's: `ChatHost.words` and the labels of `ChatHost.tools`.
    it('say nothing of the file server a chat was first made for', () => {
        const FOREIGN = /\bRAG\b|rag-system|フォルダ|folder|ストレージ|エクスプローラ|explorer|インデックス|\bindex(ed)?\b|写真メタデータ/i;
        const found = (['en', 'ja'] as const).flatMap((language) => {
            const flat = (tree: unknown, prefix = ''): Array<[string, string]> =>
                typeof tree === 'string'
                    ? [[prefix, tree]]
                    : Object.entries(tree as Record<string, unknown>).flatMap(([key, child]) => flat(child, prefix ? `${prefix}.${key}` : key));
            return flat(resources[language]).filter(([, words]) => FOREIGN.test(words)).map(([key, words]) => `${language} ${key}: ${words}`);
        });
        expect(found).toEqual([]);
    });
});
