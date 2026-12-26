import type { ResourceLanguage } from 'i18next';
import chatEn from '../../chat/locales/en.json';
import chatJa from '../../chat/locales/ja.json';
import en from '../en/translation.json';
import enViewers from '../en/viewers.json';
import ja from '../ja/translation.json';
import jaViewers from '../ja/viewers.json';

/** The catalogs as the app reads them (i18n.ts), by language: for a test that needs all the words at once. */
export const CATALOGS = {
    en: { translation: en, chat: chatEn, viewers: enViewers },
    ja: { translation: ja, chat: chatJa, viewers: jaViewers },
} as const satisfies Record<string, Record<string, ResourceLanguage>>;
