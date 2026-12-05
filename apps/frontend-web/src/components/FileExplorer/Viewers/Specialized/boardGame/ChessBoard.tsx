import React from 'react';
import type { ChessPosition } from './chess';
import { CHESS } from './palette';
import styles from './ChessBoard.module.css';

// The filled glyphs are used for both colours and tinted with the fill, so
// white and black pieces differ in colour only; U+FE0E asks for the text
// (not emoji) form of the pawn.
const GLYPH: Record<string, string> = { K: '♚', Q: '♛', R: '♜', B: '♝', N: '♞', P: '♟︎' };

const S = 40;
const M = 18;

interface ChessBoardProps {
    pos: ChessPosition;
    last: [number, number] | null;
    flipped: boolean;
    label: string;
}

const ChessBoard: React.FC<ChessBoardProps> = ({ pos, last, flipped, label }) => {
    const size = S * 8 + M * 2;
    const at = (i: number) => {
        const f = i % 8, r = Math.floor(i / 8);
        return { x: M + (flipped ? 7 - f : f) * S, y: M + (flipped ? 7 - r : r) * S };
    };
    const cells: React.ReactNode[] = [];
    for (let i = 0; i < 64; i++) {
        const { x, y } = at(i);
        const dark = ((i % 8) + Math.floor(i / 8)) % 2 === 1;
        cells.push(<rect key={`s${i}`} x={x} y={y} width={S} height={S} fill={dark ? CHESS.dark : CHESS.light} />);
        if (last && (i === last[0] || i === last[1])) cells.push(<rect key={`h${i}`} x={x} y={y} width={S} height={S} fill={CHESS.lastMove} />);
    }
    const pieces: React.ReactNode[] = [];
    pos.board.forEach((p, i) => {
        if (!p) return;
        const { x, y } = at(i);
        const white = p === p.toUpperCase();
        pieces.push(
            <text
                key={`p${i}`} x={x + S / 2} y={y + S / 2 + 1} textAnchor="middle" dominantBaseline="central"
                fontSize={S * 0.86} fill={white ? CHESS.whiteFill : CHESS.blackFill}
                stroke={white ? CHESS.whiteStroke : CHESS.blackStroke} strokeWidth={white ? 1.1 : 0.5} paintOrder="stroke"
            >
                {GLYPH[p.toUpperCase()]}
            </text>,
        );
    });
    const coords: React.ReactNode[] = [];
    for (let k = 0; k < 8; k++) {
        const col = flipped ? 7 - k : k;
        coords.push(
            <text key={`f${k}`} className={styles.coord} x={M + k * S + S / 2} y={size - 5} textAnchor="middle">{String.fromCharCode(97 + col)}</text>,
            <text key={`r${k}`} className={styles.coord} x={7} y={M + k * S + S / 2} textAnchor="middle" dominantBaseline="central">{flipped ? k + 1 : 8 - k}</text>,
        );
    }
    return (
        <svg className={styles.svg} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label}>
            {cells}
            {pieces}
            {coords}
        </svg>
    );
};

export default ChessBoard;
