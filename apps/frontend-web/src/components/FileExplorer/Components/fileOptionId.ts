import type React from 'react';

/**
 * The `id` of a file's row in the list or tile in the grid. The explorer's
 * key-handling container names the row under the keyboard cursor with
 * `aria-activedescendant`, so both sides build it the same way here.
 */
export const fileOptionId = (prefix: string, fileId: React.Key): string => `${prefix}-file-${fileId}`;
