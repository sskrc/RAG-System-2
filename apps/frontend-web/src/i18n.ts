import i18n, { type ResourceLanguage } from 'i18next';
import { initReactI18next } from 'react-i18next';

/** The languages the UI is written in. */
const UI_LANGUAGES = ['ja', 'en'] as const;
export type UiLanguage = (typeof UI_LANGUAGES)[number];

/** Where a person's own choice of language is kept (the settings page writes it). */
const OWN_LANGUAGE_KEY = 'rag-ui-language';

const asUiLanguage = (value: string | null | undefined): UiLanguage | null => {
    const primary = (value ?? '').trim().toLowerCase().split('-')[0];
    return (UI_LANGUAGES as readonly string[]).includes(primary) ? (primary as UiLanguage) : null;
};

/**
 * The UI's language: the person's own choice, else the instance's default,
 * else the browser's (architecture-review-ui-shell-2026-10-18.md). One rule
 * for the signed-in pages and a share link alike. It used to be decided in
 * four places three ways: the shared page always took the instance default
 * over the visitor's choice, and an administrator changing the instance
 * default changed their own language with it.
 */
export const pickUiLanguage = (
    own: string | null | undefined,
    instanceDefault: string | null | undefined,
    browser: string | null | undefined,
): UiLanguage => asUiLanguage(own) ?? asUiLanguage(instanceDefault) ?? asUiLanguage(browser) ?? 'en';

const ownUiLanguage = (): string | null => {
    try {
        return localStorage.getItem(OWN_LANGUAGE_KEY);
    } catch {
        return null;
    }
};

const browserLanguage = (): string | null => (typeof navigator === 'undefined' ? null : navigator.language);

type Catalog = 'translation' | 'chat' | 'viewers';

/**
 * The words, a file for each language and each part of the app, read when they
 * are needed: those of the language shown and no other's (Issue #44).
 *
 * - `translation`: what the app says before a file is opened;
 * - `chat`: the chat's own (`chat/locales/`);
 * - `viewers`: `preview.*`, what the file viewers and the editor say. They are
 *   three quarters of all the words, and every format adds its own, so they come
 *   with the viewer (`withViewerWords`) and not with the first page.
 *
 * A key is asked for without saying which it is in: one that `translation` does
 * not have is looked for in the other two (`fallbackNS`).
 */
const CATALOGS: Record<Catalog, Record<UiLanguage, () => Promise<{ default: ResourceLanguage }>>> = {
    translation: {
        en: () => import('./locales/en/translation.json'),
        ja: () => import('./locales/ja/translation.json'),
    },
    chat: {
        en: () => import('./chat/locales/en.json'),
        ja: () => import('./chat/locales/ja.json'),
    },
    viewers: {
        en: () => import('./locales/en/viewers.json'),
        ja: () => import('./locales/ja/viewers.json'),
    },
};

/** The catalogs the page shows words of: what a language needs before it is shown. */
const used = new Set<Catalog>(['translation', 'chat']);

const missingOf = (language: string) => [...used].filter((catalog) => !i18n.hasResourceBundle(language, catalog));

/** Reads what `language` lacks of the catalogs in use. Rejects when a file cannot be read; the next call asks again. */
const readWords = async (language: UiLanguage) => {
    // Again after the wait: a viewer opened meanwhile adds its catalog.
    for (let missing = missingOf(language); missing.length > 0; missing = missingOf(language)) {
        await Promise.all(missing.map(async (catalog) => {
            const words = await CATALOGS[catalog][language]();
            i18n.addResourceBundle(language, catalog, words.default);
        }));
    }
};

let wanted: UiLanguage = pickUiLanguage(ownUiLanguage(), null, browserLanguage());

void i18n
    .use(initReactI18next)
    .init({
        resources: {},
        lng: wanted,
        // Every language has every key (translationKeys.test.ts): there is none to fall back to.
        fallbackLng: false,
        ns: ['translation', 'chat', 'viewers'] satisfies Catalog[],
        defaultNS: 'translation' satisfies Catalog,
        fallbackNS: ['chat', 'viewers'] satisfies Catalog[],
        interpolation: {
            escapeValue: false
        }
    });

/**
 * The words of the first page. The page is drawn after them (main.tsx), and
 * without them it says that it could not be loaded, not the keys.
 */
export const firstWords: Promise<void> = readWords(wanted);

/** Shows `language` once its words are in. When they cannot be read, the language shown stays, and this rejects. */
const showLanguage = async (language: UiLanguage) => {
    wanted = language;
    if (i18n.language === language) return;
    await readWords(language);
    // Another was asked for while this one was read.
    if (wanted === language) await i18n.changeLanguage(language);
};

/** Apply the rule, with the instance's default once the shell settings are in. */
export const applyUiLanguage = (instanceDefault?: string | null) => {
    showLanguage(pickUiLanguage(ownUiLanguage(), instanceDefault, browserLanguage()))
        .catch((error: unknown) => console.error('the words of the language could not be loaded', error));
};

/** The person's own choice, kept and applied. Rejects when its words cannot be read (the choice is kept for the next time). */
export const setOwnUiLanguage = (language: UiLanguage): Promise<void> => {
    try {
        localStorage.setItem(OWN_LANGUAGE_KEY, language);
    } catch {
        // Applied for this page all the same.
    }
    return showLanguage(language);
};

/** The viewers' words in the language shown, which may change while they are read. */
const readViewerWords = async () => {
    used.add('viewers');
    while (missingOf(i18n.language).length > 0) await readWords(i18n.language as UiLanguage);
};

/**
 * `load` (the import of a module that draws `preview.*`), answered once the
 * viewers' words are in too. The two are read side by side. Every import that
 * leads to a viewer goes through this (viewerWords.test.ts).
 */
export const withViewerWords = async <T>(load: () => Promise<T>): Promise<T> => {
    const [module] = await Promise.all([load(), readViewerWords()]);
    return module;
};

export default i18n;
