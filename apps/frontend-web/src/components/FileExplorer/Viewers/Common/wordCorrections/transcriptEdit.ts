import type { WordEdit } from './useWordCorrections';

/** A chunk of a transcript, with its place in the stored list. */
export interface PlacedChunk {
    index: number;
    text: string;
}

/**
 * The edit that makes a line of the list say `text`. A line is several chunks
 * of the transcript, each with its own time; only the ones whose words change
 * are named, so the rest keep theirs. `null` when nothing changes.
 */
export const transcriptEdit = (chunks: readonly PlacedChunk[], text: string): WordEdit | null => {
    const said = text.replace(/\s*\n\s*/g, ' ').trim();
    if (chunks.length === 0 || said === chunks.map((chunk) => chunk.text).join('')) return null;
    let first = 0;
    let last = chunks.length - 1;
    let from = 0;
    let to = said.length;
    while (first < last && said.startsWith(chunks[first].text, from)) {
        from += chunks[first].text.length;
        first += 1;
    }
    while (last > first && to - chunks[last].text.length >= from && said.endsWith(chunks[last].text, to)) {
        to -= chunks[last].text.length;
        last -= 1;
    }
    return {
        at: `/chunks/${chunks[first].index}`,
        ...(last > first ? { through: chunks[last].index } : {}),
        was: chunks.slice(first, last + 1).map((chunk) => chunk.text).join(''),
        text: said.slice(from, to),
    };
};
