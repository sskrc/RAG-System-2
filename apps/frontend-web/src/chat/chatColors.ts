/**
 * The colours the chat takes from the app: the names of its `--chat-*`
 * variables, the whole of what an app sets to paint the chat its own way
 * (docs/chat-ui-theming.md, the table of which is this list).
 *
 * `chatScope.module.css` reads each by an internal name (`--chat-x-<role>`)
 * with its default (the value the kit's token of the same role had, in the
 * chat's theme) as the fallback; the chat's sheets read the internal names.
 * `<ai-chat>` reads this list to take `colors` (a name not in it is
 * refused) and to carry the values the page gave the element over to the layer
 * its dialogs are drawn on (chatLayer.tsx). `chatThemeContract.test.ts` holds
 * this list, the defaults, what the sheets read and the document's table to
 * one set.
 */
export const CHAT_COLORS = [
    // Text
    '--chat-text-primary',
    '--chat-text-secondary',
    '--chat-text-muted',
    '--chat-text-on-accent',
    // Lines and surfaces
    '--chat-border-color',
    '--chat-border-strong',
    '--chat-surface-color',
    '--chat-surface-hover',
    '--chat-surface-active',
    '--chat-bg-elevated',
    '--chat-panel-strong',
    '--chat-code-bg',
    '--chat-bar-sunken',
    // Accent
    '--chat-accent-primary',
    '--chat-accent-solid',
    '--chat-accent-soft',
    '--chat-accent-border',
    '--chat-accent-secondary',
    '--chat-accent-secondary-soft',
    // Status
    '--chat-danger',
    '--chat-danger-solid',
    '--chat-danger-soft',
    '--chat-danger-border',
    '--chat-warning',
    '--chat-warning-soft',
    '--chat-warning-border',
    '--chat-success',
    '--chat-success-soft',
    '--chat-success-border',
    '--chat-info',
    '--chat-info-solid',
    '--chat-info-soft',
    '--chat-info-border',
    // Code in an answer
    '--chat-syntax-plain',
    '--chat-syntax-comment',
    '--chat-syntax-keyword',
    '--chat-syntax-string',
    '--chat-syntax-function',
    '--chat-syntax-type',
    '--chat-syntax-number',
    '--chat-syntax-attr',
    '--chat-syntax-deleted',
    // Over a picture and behind a dialog
    '--chat-overlay-scrim',
    '--chat-on-media-plate',
    '--chat-on-media-text',
    '--chat-on-media-danger',
    '--chat-on-media-border',
    '--chat-media-ground',
] as const;

export type ChatColor = (typeof CHAT_COLORS)[number];

const NAMES: ReadonlySet<string> = new Set(CHAT_COLORS);

/** Whether `name` is one of the chat's colours. */
export const isChatColor = (name: string): name is ChatColor => NAMES.has(name);
