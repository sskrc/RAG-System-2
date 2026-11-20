import { createContext } from 'react';

/** The chat's two themes: the one a host's `theme` names, and the pair of defaults it paints with. */
export type ChatTheme = 'dark' | 'light';

export const DEFAULT_CHAT_THEME: ChatTheme = 'dark';

export const isChatTheme = (value: unknown): value is ChatTheme => value === 'dark' || value === 'light';

/**
 * The chat's theme, for what cannot read a CSS variable: a diagram laid out
 * by a script is given its colours as values. Everything else is painted by
 * `--chat-*` and does not ask.
 */
export const ChatThemeContext = createContext<ChatTheme>(DEFAULT_CHAT_THEME);
