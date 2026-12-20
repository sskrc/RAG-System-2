import { useContext } from 'react';
import { useTranslation } from 'react-i18next';
import { ChatHostContext, type ChatHost, type ChatHostWords } from './chatHost';

/** The language an app's words are kept in for a screen's language: Japanese, else English. */
export const wordsLanguage = (language: string): 'ja' | 'en' => (language.toLowerCase().startsWith('ja') ? 'ja' : 'en');

/** What fills a sentence's `{{…}}`: `{{name}}` from `name`, and so on. */
export type WordValues = Readonly<Record<string, string | number>>;

/**
 * The app's own words for `key` in the screen's language, with each `{{…}}`
 * filled in from `values` (one `values` has no entry for is left as it is), or
 * undefined when the app gave none (the caller then says the chat's general
 * one, `chat.attachments.save` and the like).
 */
export const hostWord = (host: Pick<ChatHost, 'words'>, language: string, key: keyof ChatHostWords, values: WordValues = {}): string | undefined => (
    host.words?.[wordsLanguage(language)]?.[key]?.replace(/\{\{(\w+)\}\}/g, (whole, name: string) => (name in values ? String(values[name]) : whole))
);

/**
 * Says a sentence in the app's words where it gave them, else in the chat's:
 * `say('placesChip', 'chat.places.chip')`. A piece outside an app (a test's,
 * with no `ChatHostContext`) says the chat's.
 */
export const useHostWords = () => {
    const host = useContext(ChatHostContext);
    const { t, i18n } = useTranslation();
    return (key: keyof ChatHostWords, chatKey: string, values: WordValues = {}): string => (
        (host && hostWord(host, i18n.language, key, values)) ?? t(chatKey, values)
    );
};
