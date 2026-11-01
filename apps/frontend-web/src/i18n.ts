import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';

import { resources as chatResources } from '@rag-system/chat-ui/locales';
import { resources as uiKitResources } from '@rag-system/ui-kit/locales';
import enTranslation from './locales/en/translation.json';
import jaTranslation from './locales/ja/translation.json';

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

/** Apply the rule, with the instance's default once the shell settings are in. */
export const applyUiLanguage = (instanceDefault?: string | null) => {
    const language = pickUiLanguage(ownUiLanguage(), instanceDefault, browserLanguage());
    if (i18n.language !== language) void i18n.changeLanguage(language);
};

/** The person's own choice, kept and applied. */
export const setOwnUiLanguage = (language: UiLanguage) => {
    try {
        localStorage.setItem(OWN_LANGUAGE_KEY, language);
    } catch {
        // Applied for this page all the same.
    }
    void i18n.changeLanguage(language);
};

void i18n
    .use(initReactI18next)
    .init({
        resources: {
            en: { translation: enTranslation },
            ja: { translation: jaTranslation }
        },
        lng: pickUiLanguage(ownUiLanguage(), null, browserLanguage()),
        fallbackLng: 'en',
        interpolation: {
            escapeValue: false
        }
    });

// The kit's words (shortcut sheet, Markdown, dialogs' buttons) and the chat's
// join the app's own; what the app already says is not replaced.
for (const language of UI_LANGUAGES) {
    i18n.addResourceBundle(language, 'translation', uiKitResources[language], true, false);
    i18n.addResourceBundle(language, 'translation', chatResources[language], true, false);
}

export default i18n;
