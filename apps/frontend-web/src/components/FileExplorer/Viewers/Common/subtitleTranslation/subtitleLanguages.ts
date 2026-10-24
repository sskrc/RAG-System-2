/** The languages the server translates subtitles into (`services::subtitle_translate::LANGUAGES`): tag and the language's own name. */
export const SUBTITLE_LANGUAGES = [
    { tag: 'ja', name: '日本語' },
    { tag: 'en', name: 'English' },
    { tag: 'zh', name: '简体中文' },
    { tag: 'zh-TW', name: '繁體中文' },
    { tag: 'ko', name: '한국어' },
    { tag: 'fr', name: 'Français' },
    { tag: 'de', name: 'Deutsch' },
    { tag: 'es', name: 'Español' },
    { tag: 'it', name: 'Italiano' },
    { tag: 'pt', name: 'Português' },
    { tag: 'ru', name: 'Русский' },
    { tag: 'hi', name: 'हिन्दी' },
] as const;

export type SubtitleLanguage = (typeof SUBTITLE_LANGUAGES)[number]['tag'];
