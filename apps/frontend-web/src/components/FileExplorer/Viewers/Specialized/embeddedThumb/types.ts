import type { FoundImage } from './images';

/** One line of the facts table. `id` is translated (`preview.embeddedThumb.fact.<id>`) unless `label` is given. */
export interface Fact {
    id: string;
    label?: string;
    value: string;
}

export interface ThumbDoc {
    /** The format's own name (a product name, not translated). */
    format: string;
    /** The picture the file carries, and where in the file it was found. */
    image: (FoundImage & { source: string }) | null;
    facts: Fact[];
    /** Names inside the container (streams of an OLE file, entries of a zip), as far as they are listed. */
    entries: string[];
}

/** Why a file is not drawn at all: `notFormat` (the bytes are not this format), `tooLarge`, `unreadable`. */
export class ThumbError extends Error {
    constructor(readonly code: 'notFormat' | 'tooLarge' | 'unreadable') {
        super(code);
        this.name = 'ThumbError';
    }
}
