import { resources as chat } from './locales';

/**
 * The words `<ai-chat>` starts i18next with: the chat's, in the `translation`
 * namespace of i18next's `resources`. An app that holds the chat as a
 * component adds the two trees to its own i18next instead (`locales/index.ts`);
 * the element keeps an instance of its own, so a page with no i18next has one,
 * and a page with its own does not change.
 */
export const elementResources = {
    en: { translation: chat.en },
    ja: { translation: chat.ja },
} as const;

/** The languages the words are written in, as `locale` may name them. */
export const ELEMENT_LANGUAGES = ['en', 'ja'] as const;
export type ElementLanguage = (typeof ELEMENT_LANGUAGES)[number];
