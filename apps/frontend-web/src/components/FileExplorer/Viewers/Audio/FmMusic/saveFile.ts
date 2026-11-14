/* Saving text the person asked for, and the names that go with it.

   A file name comes from the file the person opened, and may hold what a name should not: a line break would end the line
   of a bank's name and start another, a slash would make the saved name a path. */

import { isUnprintable } from './fmSongText';

/** `text` as one line of plain characters: controls and line breaks become nothing (or a space between words). */
export function oneLine(text: string): string {
    return Array.from(text.replace(/[\t\r\n]+/g, ' ')).filter((char) => !isUnprintable(char.codePointAt(0) ?? 0)).join('').trim();
}

/** The name a saved file gets from the opened file's: no extension, no controls, no `/` or `\`. */
export function savedStem(filename: string, fallback: string): string {
    const stem = oneLine(filename).replace(/\.[^.]*$/, '').replace(/[/\\]/g, '');
    return stem.trim() || fallback;
}

/** How long the address of a saved file stays valid after the click: some browsers start the save later than the click. */
export const REVOKE_AFTER_MS = 4000;

export function saveText(name: string, text: string): void {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = name;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), REVOKE_AFTER_MS);
}
