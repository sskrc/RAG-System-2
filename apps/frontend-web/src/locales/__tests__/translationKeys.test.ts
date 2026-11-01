import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { resources as chat } from '@rag-system/chat-ui/locales';
import { resources as uiKit } from '@rag-system/ui-kit/locales';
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
/** The kit's and the chat's sources: their components ask for keys their own bundles answer. */
const KIT_SRC = join(fileURLToPath(new URL('../../../../ui-kit/src/', import.meta.url)));
const CHAT_SRC = join(fileURLToPath(new URL('../../../../chat-ui/src/', import.meta.url)));
const SOURCE_ROOTS = [SRC, KIT_SRC, CHAT_SRC];

/** A source file as the failure names it: the app's by its path in `src/`, a package's under its name. */
const nameOf = (root: string, file: string) => (root === SRC ? file.slice(SRC.length) : `${root === KIT_SRC ? 'ui-kit' : 'chat-ui'}/${file.slice(root.length)}`);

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

/** The app's catalog with the kit's and the chat's bundles added, as the page has it. */
const EN = new Set([...flatten(en), ...flatten(uiKit.en), ...flatten(chat.en)]);
const JA = new Set([...flatten(ja), ...flatten(uiKit.ja), ...flatten(chat.ja)]);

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
