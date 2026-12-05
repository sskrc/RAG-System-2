import React from 'react';
import { HAND_KINDS, KIND_CHAR, cellOf, type HandKind, type Kind, type ShogiPosition } from './shogi';
import { toKanjiDigit } from './text';
import { SHOGI } from './palette';
import styles from './ShogiBoard.module.css';

const S = 44;
const BX = 34; // left margin for the gote hand column
const HAND_W = 40;
const TOP = 22;

interface ShogiBoardProps {
    pos: ShogiPosition;
    last: [number, number] | null;
    label: string;
}

/** The piece outline: a pentagon with its point toward the opponent. */
const piecePath = (cx: number, cy: number, w: number, h: number) =>
    `M ${cx} ${cy - h / 2} L ${cx + w / 2} ${cy - h / 2 + h * 0.2} L ${cx + w * 0.58} ${cy + h / 2} L ${cx - w * 0.58} ${cy + h / 2} L ${cx - w / 2} ${cy - h / 2 + h * 0.2} Z`;

const Glyph: React.FC<{ kind: Kind; side: 0 | 1; cx: number; cy: number; scale?: number }> = ({ kind, side, cx, cy, scale = 1 }) => {
    const promoted = kind === 'TO' || kind === 'NY' || kind === 'NK' || kind === 'NG' || kind === 'UM' || kind === 'RY';
    const ch = kind === 'OU' && side === 1 ? '王' : KIND_CHAR[kind];
    const w = S * 0.74 * scale, h = S * 0.86 * scale;
    return (
        <g transform={side === 1 ? `rotate(180 ${cx} ${cy})` : undefined}>
            <path d={piecePath(cx, cy, w, h)} fill={SHOGI.piece} stroke={SHOGI.pieceEdge} strokeWidth={1} />
            <text x={cx} y={cy + 2 * scale} textAnchor="middle" dominantBaseline="central" fontSize={S * 0.52 * scale} fontWeight={600}
                fill={promoted ? SHOGI.promoted : SHOGI.ink}>{ch}</text>
        </g>
    );
};

const ShogiBoard: React.FC<ShogiBoardProps> = ({ pos, last, label }) => {
    const gridW = S * 9;
    const W = BX + HAND_W + gridW + HAND_W + BX;
    const H = TOP * 2 + gridW;
    const ox = BX + HAND_W; // board origin x
    const oy = TOP;
    const lines: React.ReactNode[] = [];
    for (let i = 0; i <= 9; i++) {
        lines.push(
            <line key={`v${i}`} x1={ox + i * S} y1={oy} x2={ox + i * S} y2={oy + gridW} stroke={SHOGI.line} strokeWidth={i === 0 || i === 9 ? 1.8 : 0.9} />,
            <line key={`h${i}`} x1={ox} y1={oy + i * S} x2={ox + gridW} y2={oy + i * S} stroke={SHOGI.line} strokeWidth={i === 0 || i === 9 ? 1.8 : 0.9} />,
        );
    }
    const stars: React.ReactNode[] = [];
    for (const a of [3, 6]) for (const b of [3, 6]) stars.push(<circle key={`s${a}${b}`} cx={ox + a * S} cy={oy + b * S} r={2.5} fill={SHOGI.line} />);
    const hl: React.ReactNode[] = [];
    if (last) {
        const c = cellOf(last[0], last[1]);
        hl.push(<rect key="hl" x={ox + (c % 9) * S} y={oy + Math.floor(c / 9) * S} width={S} height={S} fill={SHOGI.lastMove} />);
    }
    const pieces: React.ReactNode[] = [];
    pos.board.forEach((p, i) => {
        if (!p) return;
        pieces.push(<Glyph key={`p${i}`} kind={p.kind} side={p.side} cx={ox + (i % 9) * S + S / 2} cy={oy + Math.floor(i / 9) * S + S / 2} />);
    });
    const coords: React.ReactNode[] = [];
    for (let k = 0; k < 9; k++) {
        coords.push(
            <text key={`cf${k}`} className={styles.coord} x={ox + k * S + S / 2} y={oy - 7} textAnchor="middle" style={{ fill: SHOGI.coord }}>{9 - k}</text>,
            <text key={`cr${k}`} className={styles.coord} x={ox + gridW + 8} y={oy + k * S + S / 2} dominantBaseline="central" style={{ fill: SHOGI.coord }}>{toKanjiDigit(k + 1)}</text>,
        );
    }
    // Hands: gote's (rotated) at the top-left, sente's at the bottom-right of the board.
    const handEls = (side: 0 | 1) => {
        const kinds = HAND_KINDS.filter((k: HandKind) => (pos.hands[side][k] ?? 0) > 0);
        const x0 = side === 1 ? 34 : ox + gridW + 43;
        return kinds.map((k, i) => {
            const n = pos.hands[side][k] ?? 0;
            const y = side === 1 ? oy + 24 + i * 34 : oy + gridW - 24 - i * 34;
            return (
                <g key={`h${side}${k}`}>
                    <Glyph kind={k} side={side} cx={x0} cy={y} scale={0.62} />
                    {n > 1 && (
                        <text x={x0 + 20} y={y + (side === 1 ? -9 : 9)} fontSize={12} fill={SHOGI.ink} textAnchor="middle" dominantBaseline="central">{n}</text>
                    )}
                </g>
            );
        });
    };
    return (
        <svg className={styles.svg} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
            <rect x={ox - 4} y={oy - 4} width={gridW + 8} height={gridW + 8} fill={SHOGI.board} rx={3} />
            <rect x={2} y={oy - 4} width={BX + HAND_W - 8} height={gridW + 8} fill={SHOGI.handGround} opacity={0.35} rx={3} />
            <rect x={ox + gridW + 10} y={oy - 4} width={BX + HAND_W - 8} height={gridW + 8} fill={SHOGI.handGround} opacity={0.35} rx={3} />
            {hl}
            {lines}
            {stars}
            {coords}
            {pieces}
            {handEls(1)}
            {handEls(0)}
        </svg>
    );
};

export default ShogiBoard;
