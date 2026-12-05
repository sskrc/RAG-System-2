import React from 'react';
import { goPointName, type GoFrame, type GoMove } from './go';
import { GO } from './palette';
import styles from './GoBoard.module.css';

const S = 28;
const M = 24;

interface GoBoardProps {
    frame: GoFrame;
    showNumbers: boolean;
    /** The move the board is at (for its labels and branch marks); undefined at the start. */
    move?: GoMove;
    /** Alternatives to the NEXT move, drawn as marks on the empty points. */
    nextBranches?: Array<[number, number]>;
    label: string;
}

const STARS: Record<number, number[]> = {
    19: [3, 9, 15], 13: [3, 6, 9], 9: [2, 4, 6],
};

const GoBoard: React.FC<GoBoardProps> = ({ frame, showNumbers, move, nextBranches, label }) => {
    const { cols, rows, stones, numbers, last } = frame;
    const W = M * 2 + S * (cols - 1);
    const H = M * 2 + S * (rows - 1);
    const px = (x: number) => M + x * S;
    const py = (y: number) => M + y * S;
    const lines: React.ReactNode[] = [];
    for (let x = 0; x < cols; x++) lines.push(<line key={`v${x}`} x1={px(x)} y1={py(0)} x2={px(x)} y2={py(rows - 1)} stroke={GO.line} strokeWidth={x === 0 || x === cols - 1 ? 1.6 : 0.8} />);
    for (let y = 0; y < rows; y++) lines.push(<line key={`h${y}`} x1={px(0)} y1={py(y)} x2={px(cols - 1)} y2={py(y)} stroke={GO.line} strokeWidth={y === 0 || y === rows - 1 ? 1.6 : 0.8} />);
    const stars: React.ReactNode[] = [];
    const sx = cols === rows ? STARS[cols] : undefined;
    if (sx) for (const a of sx) for (const b of sx) stars.push(<circle key={`st${a}-${b}`} cx={px(a)} cy={py(b)} r={2.6} fill={GO.line} />);
    const stoneEls: React.ReactNode[] = [];
    for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
            const c = stones[y * cols + x];
            if (!c) continue;
            const isLast = last && last[0] === x && last[1] === y;
            const n = numbers[y * cols + x];
            stoneEls.push(
                <g key={`s${x}-${y}`}>
                    <circle cx={px(x)} cy={py(y)} r={S * 0.47} fill={c === 1 ? GO.black : GO.white} stroke={c === 1 ? GO.blackEdge : GO.whiteEdge} strokeWidth={0.8} />
                    {showNumbers && n > 0 && (
                        <text x={px(x)} y={py(y)} textAnchor="middle" dominantBaseline="central" fontSize={n > 99 ? 10 : 12} fill={c === 1 ? GO.onBlackText : GO.onWhiteText}>{n}</text>
                    )}
                    {isLast && !(showNumbers && n > 0) && <circle cx={px(x)} cy={py(y)} r={S * 0.22} fill="none" stroke={GO.lastMove} strokeWidth={2} />}
                    {isLast && showNumbers && n > 0 && <circle cx={px(x)} cy={py(y)} r={S * 0.47} fill="none" stroke={GO.lastMove} strokeWidth={2} />}
                </g>,
            );
        }
    }
    const marks: React.ReactNode[] = [];
    for (const [x, y] of nextBranches ?? []) {
        if (!stones[y * cols + x]) marks.push(<rect key={`b${x}-${y}`} x={px(x) - 6} y={py(y) - 6} width={12} height={12} fill="none" stroke={GO.branch} strokeWidth={2} />);
    }
    for (const [x, y, text] of move?.labels ?? []) {
        const c = stones[y * cols + x];
        marks.push(
            <text key={`l${x}-${y}`} x={px(x)} y={py(y)} textAnchor="middle" dominantBaseline="central" fontSize={13} fontWeight={700}
                fill={c === 1 ? GO.onBlackText : c === 2 ? GO.onWhiteText : GO.onEmptyText}
                stroke={c ? undefined : GO.board} strokeWidth={c ? 0 : 3} paintOrder="stroke">{text}</text>,
        );
    }
    const coords: React.ReactNode[] = [];
    for (let x = 0; x < cols; x++) coords.push(<text key={`cx${x}`} className={styles.coord} x={px(x)} y={H - 6} textAnchor="middle" style={{ fill: GO.coord }}>{goPointName(x, 0, rows).replace(/\d+/, '')}</text>);
    for (let y = 0; y < rows; y++) coords.push(<text key={`cy${y}`} className={styles.coord} x={6} y={py(y)} dominantBaseline="central" style={{ fill: GO.coord }}>{rows - y}</text>);
    return (
        <svg className={styles.svg} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
            <rect x={0} y={0} width={W} height={H} fill={GO.board} rx={4} />
            {lines}
            {stars}
            {coords}
            {stoneEls}
            {marks}
        </svg>
    );
};

export default GoBoard;
