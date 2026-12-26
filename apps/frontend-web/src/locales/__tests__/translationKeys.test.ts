import { createInstance } from 'i18next';
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { askedKeys, pluralBases, pluralProblems } from '../../chat/locales/__tests__/pluralKeys';
import { resources as chat } from '../../chat/locales/index';
import en from '../en/translation.json';
import ja from '../ja/translation.json';

/**
 * i18n key coverage, enforced instead of documented.
 *
 * `errors.boundary.*` shipped without any entry here, and because those calls
 * pass no fallback i18next rendered the raw key: the error screen said
 * "errors.boundary.title". A one-off audit script would have caught it once;
 * this catches it on every `pnpm test`.
 */

const SRC = join(fileURLToPath(new URL('../../', import.meta.url)));
/** The app's sources, the chat's (`src/chat/`) among them: its components ask for keys its own bundle answers. */
const SOURCE_ROOTS = [SRC];

/** A source file as the failure names it: by its path in `src/`. */
const nameOf = (root: string, file: string) => file.slice(root.length);

/** Every `t('some.key'...)` with a literal key. Template literals are dynamic and skipped. */
const KEY_CALL = /\bt\(\s*(['"])([A-Za-z0-9_.-]+)\1/g;

const collectSourceFiles = (dir: string, out: string[] = []) => {
    for (const entry of readdirSync(dir)) {
        const path = join(dir, entry);
        if (statSync(path).isDirectory()) {
            // The catalogs themselves, and the vendored libraries, hold no t() calls.
            if (entry === 'locales' || entry === 'lib' || entry === 'libs') continue;
            collectSourceFiles(path, out);
        } else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry)) {
            out.push(path);
        }
    }
    return out;
};

const usedKeys = () => {
    const keys = new Map<string, string>();
    for (const root of SOURCE_ROOTS) {
        for (const file of collectSourceFiles(root)) {
            const source = readFileSync(file, 'utf-8');
            for (const match of source.matchAll(KEY_CALL)) {
                if (!keys.has(match[2])) keys.set(match[2], nameOf(root, file));
            }
        }
    }
    return keys;
};

/** The keys read with no name in the source that the test can see, by their beginning, and what reads them. */
const READ_AS_A_TREE: Readonly<Record<string, string>> = {
    'chatHost.': 'the chat\'s host is given the whole tree as its words (`RAG_CHAT_WORDS`), and reads it by `ChatHostWords`',
};

/**
 * What the sources may ask for: every name in quotes (a key goes through a table, a `labelKey` or a condition before
 * `t()` as often as it is written in it), the beginning of every name built at run time (`` `chat.tools.${tool}` ``),
 * and the trees read whole (`returnObjects`).
 */
const askedInSources = () => {
    const names = new Set<string>();
    const beginnings = new Set(Object.keys(READ_AS_A_TREE));
    for (const root of SOURCE_ROOTS) {
        for (const file of collectSourceFiles(root)) {
            const source = readFileSync(file, 'utf-8');
            for (const [, name] of source.matchAll(/['"`]([A-Za-z][\w-]*(?:\.[\w-]+)+)['"`]/g)) names.add(name);
            for (const [, beginning] of source.matchAll(/`([A-Za-z][\w-]*\.[\w.-]*)\$\{/g)) beginnings.add(beginning);
            for (const [, beginning] of source.matchAll(/['"]([A-Za-z][\w-]*\.[\w.-]*)['"]\s*\+/g)) beginnings.add(beginning);
            for (const [, , tree] of source.matchAll(/\bt\(\s*(['"])([\w.-]+)\1\s*,\s*\{[^}]*\breturnObjects\b/g)) beginnings.add(`${tree}.`);
        }
    }
    return { names, beginnings: [...beginnings] };
};

/** Flattened paths, including the intermediate objects (`returnObjects: true` reads those). */
const flatten = (value: unknown, prefix = '', out = new Set<string>()) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
        for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
            const path = prefix ? `${prefix}.${key}` : key;
            out.add(path);
            flatten(child, path, out);
        }
    }
    return out;
};

/** The app's catalog with the chat's bundle added, as the page has it. */
const EN_PATHS = new Set([...flatten(en), ...flatten(chat.en)]);
const JA_PATHS = new Set([...flatten(ja), ...flatten(chat.ja)]);
/** The paths that hold others, and are no sentence themselves. */
const TREES = new Set([...EN_PATHS].map((path) => path.slice(0, path.lastIndexOf('.'))));
/** The same as the code asks for them: a sentence that changes with a number is one key. */
const PLURALS = pluralBases(EN_PATHS);
const EN = askedKeys(EN_PATHS, PLURALS);
const JA = askedKeys(JA_PATHS, PLURALS);

describe('translation catalogs', () => {
    it('define every key the source resolves statically', () => {
        const missing: string[] = [];
        for (const [key, file] of usedKeys()) {
            const gaps = [!EN.has(key) && 'en', !JA.has(key) && 'ja'].filter(Boolean);
            if (gaps.length) missing.push(`${key} (missing in ${gaps.join(', ')}) — ${file}`);
        }
        expect(missing).toEqual([]);
    });

    it('keeps en and ja in sync', () => {
        expect([...EN].filter((key) => !JA.has(key)).sort()).toEqual([]);
        expect([...JA].filter((key) => !EN.has(key)).sort()).toEqual([]);
    });

    // About 180 sentences nothing drew any more were taken out when this was written (project-review-fixes-2026-12-26.md).
    it('define nothing the source does not ask for', () => {
        const { names, beginnings } = askedInSources();
        const sentences = askedKeys([...EN_PATHS].filter((path) => !TREES.has(path)), PLURALS);
        const unused = [...sentences].filter((key) => !names.has(key) && !beginnings.some((beginning) => key.startsWith(beginning)));
        expect(unused).toEqual([]);
    });

    it('writes a sentence that changes with a number in the forms i18next reads', async () => {
        expect(pluralProblems(EN_PATHS, JA_PATHS)).toEqual([]);
        const i18n = createInstance();
        await i18n.init({ lng: 'en', resources: { en: { translation: en }, ja: { translation: ja } }, interpolation: { escapeValue: false } });
        for (const language of ['en', 'ja'] as const) i18n.addResourceBundle(language, 'translation', chat[language], true, false);
        const forms = (key: string, lng: string) => [1, 5].map((count) => i18n.t(key, { count, lng }));
        expect(forms('sidebar.itemsSelected', 'en')).toEqual(['1 item selected', '5 items selected']);
        expect(forms('sidebar.itemsSelected', 'ja')).toEqual(['1 個の項目を選択中', '5 個の項目を選択中']);
        expect(PLURALS.size).toBeGreaterThan(5);
        for (const key of PLURALS) for (const lng of ['en', 'ja']) expect(forms(key, lng), `${key} (${lng})`).not.toContain(key);
    });

    /**
     * `t('a.b', 'Text')` or `t('a.b', { defaultValue: 'Text' })` with a
     * literal key. The catalogs always have the key (the first test), so the
     * fallback is never shown, and a copy nobody sees goes stale: 48 of 718
     * matched neither language when they were removed
     * (doc-code-mismatches-2026-10-06.md). The catalog is the only place for
     * the text. A key built at run time (`` t(`kind.${k}`, k) ``) keeps its
     * fallback, since the catalog may not have it.
     */
    it('keeps no inline fallback for a literal key', () => {
        const FALLBACK_CALL = /\bt\(\s*(['"])([A-Za-z0-9_.-]+)\1\s*,\s*(?:['"`]|\{[^}]*\bdefaultValue\s*:)/g;
        const found: string[] = [];
        for (const root of SOURCE_ROOTS) {
            for (const file of collectSourceFiles(root)) {
                const source = readFileSync(file, 'utf-8');
                for (const match of source.matchAll(FALLBACK_CALL)) {
                    const line = source.slice(0, match.index).split('\n').length;
                    found.push(`${nameOf(root, file)}:${line} ${match[2]}`);
                }
            }
        }
        expect(found).toEqual([]);
    });

    it('resolves the error boundary strings, which have no inline fallback', () => {
        for (const key of [
            'errors.boundary.title',
            'errors.boundary.body',
            'errors.boundary.viewerTitle',
            'errors.boundary.retry',
            'errors.boundary.reload',
            'errors.boundary.showDetails',
            'errors.boundary.hideDetails',
            'errors.boundary.staleBundleTitle',
            'errors.boundary.staleBundleBody',
        ]) {
            expect(EN.has(key), `${key} missing in en`).toBe(true);
            expect(JA.has(key), `${key} missing in ja`).toBe(true);
        }
    });
});
