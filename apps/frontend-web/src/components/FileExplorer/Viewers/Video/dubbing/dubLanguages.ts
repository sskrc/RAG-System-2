import { SUBTITLE_LANGUAGES } from '../../Common/subtitleTranslation/subtitleLanguages';
import type { Voice } from '../../../../../types/api.generated';

/** The languages a dub can be in: those the speech engine has a voice for (and the translation offers). */
export const dubLanguages = (voices: readonly Voice[]) =>
    SUBTITLE_LANGUAGES.filter(({ tag }) => voices.some((voice) => voice.lang === tag.split('-')[0]));
