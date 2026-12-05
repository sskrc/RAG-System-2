/** One step of a record, as the move list shows it. */
export interface PlyEntry {
    /** The move as written (or generated): "1. e4", "▲７六歩", "黒 D4". */
    label: string;
    /** The comment attached to the move. */
    note?: string;
    /** Lines shown next to the move that the board does not follow (variations, branches). */
    extra?: string[];
}

/** A record that can be listed before it is opened (a PGN game, an SGF tree, a mahjong round). */
export interface GameHeadline {
    title: string;
    sub?: string;
}

export type InfoRows = Array<[string, string]>;

/** Records of the same kind can differ in length by orders of magnitude: stop at these. */
export const MAX_PLIES = 4000;
export const MAX_GAMES = 5000;
