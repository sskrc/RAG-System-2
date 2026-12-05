/**
 * The text of an Anki note's field. A field is HTML the card template puts
 * into a card, with `[sound:file.mp3]` marks for audio. The preview shows the
 * words: the markup is read by a parser that runs no script and loads no
 * image (a `DOMParser` document is inert), and only its text is kept.
 */

const BLOCK_END = /<\/(?:div|p|li|tr|h[1-6])>|<br\s*\/?>/gi;

export const ankiFieldText = (html: string): string => {
    const withBreaks = html.replace(BLOCK_END, '\n');
    const text = new DOMParser().parseFromString(withBreaks, 'text/html').body.textContent ?? '';
    return text
        .replace(/\[sound:[^\]]*\]/g, '')
        .replace(/[ \t\u00a0]+/g, ' ')
        .replace(/\s*\n\s*/g, '\n')
        .trim();
};
