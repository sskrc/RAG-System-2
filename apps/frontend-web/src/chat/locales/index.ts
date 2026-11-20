import en from './en.json';
import ja from './ja.json';

/**
 * The chat's own words, one tree per language, in the app's `translation`
 * namespace under the keys its components ask for. Every key the chat asks for
 * is in these two trees, and none is outside `chat.*` and `media.blocked.*`
 * (the microphone and camera): the chat does not read the app's `common.*`,
 * `preview.*` or `jobs.*`, so a word of the app's cannot change what the chat
 * says. The chat does not start i18next: an app adds the trees to its own,
 * without replacing what it already says:
 *
 *     i18n.addResourceBundle('ja', 'translation', resources.ja, true, false);
 *
 * A test of the package reads every key the chat asks for against the trees.
 */
export const resources = { en, ja } as const;
