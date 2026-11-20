import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import type { ReactNode } from 'react';
import { resources } from '../../../locales';

/** The chat's words (English) around what a test draws, so a part that says something says it, not its key. */
const i18n = createInstance();
void i18n.init({ lng: 'en', resources: { en: { translation: resources.en } } });

export const WithWords = ({ children }: { children: ReactNode }) => <I18nextProvider i18n={i18n}>{children}</I18nextProvider>;
