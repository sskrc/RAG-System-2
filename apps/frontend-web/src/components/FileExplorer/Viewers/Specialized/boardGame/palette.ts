/**
 * The colours the board-game views paint with.
 *
 * Boards, stones, pieces and tiles are drawing data, not chrome: a chess
 * board is green-and-cream, a go board is kaya wood, a shogi board is the
 * same wood with black ink, a mahjong tile is ivory with a suit colour. They
 * read the same on a light and a dark page (each board carries its own
 * ground), so they are chosen once and do not follow the app's theme.
 * Text beside the boards uses the theme's own tokens in the .module.css.
 */

export const CHESS = {
    light: '#eeeed2',
    dark: '#769656',
    lastMove: 'rgba(255, 214, 0, 0.45)',
    whiteFill: '#fdfdfd',
    whiteStroke: '#1c1c1c',
    blackFill: '#262626',
    blackStroke: '#f2f2f2',
    coord: '#5b5b5b',
} as const;

export const GO = {
    board: '#dcb35c',
    line: '#2b2112',
    black: '#141414',
    blackEdge: '#000000',
    white: '#f6f6f2',
    whiteEdge: '#555555',
    onBlackText: '#f2f2f2',
    onWhiteText: '#141414',
    onEmptyText: '#2b2112',
    lastMove: '#e0382d',
    branch: '#2b6fd6',
    coord: '#5a4520',
} as const;

export const SHOGI = {
    board: '#e5bd72',
    line: '#3a2b12',
    piece: '#f4d99a',
    pieceEdge: '#3a2b12',
    ink: '#1a1208',
    promoted: '#c0201a',
    lastMove: 'rgba(224, 56, 45, 0.35)',
    coord: '#5a4520',
    handGround: '#e5bd72',
} as const;

export const MAHJONG = {
    tile: '#f7f3e3',
    tileEdge: '#8a8467',
    back: '#2f7d4f',
    man: '#1a1a1a',
    manMark: '#c0201a',
    pin: '#1d5fb4',
    sou: '#1f7a3a',
    wind: '#1a1a1a',
    haku: '#8a8467',
    hatsu: '#1f7a3a',
    chun: '#c0201a',
    red: '#d6281e',
    called: 'rgba(0, 0, 0, 0.35)',
    riichi: '#d6281e',
} as const;

export const CROSSWORD = {
    cell: '#ffffff',
    block: '#1b1b1b',
    line: '#4a4a4a',
    number: '#555555',
    letter: '#0b2a6b',
    wordHighlight: '#cfe3ff',
    cellHighlight: '#ffe58a',
    circle: '#888888',
} as const;
