import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FlipVertical2 } from 'lucide-react';
import ChessBoard from './ChessBoard';
import Stepper, { InfoTable } from './Stepper';
import type { ChessGame } from './chess';
import styles from './ChessView.module.css';

const ChessView: React.FC<{ game: ChessGame; labelOf: (key: string) => string }> = ({ game, labelOf }) => {
    const { t } = useTranslation();
    const [index, setIndex] = useState(0);
    const [flipped, setFlipped] = useState(false);
    const entries = game.plies;
    const pos = game.positions[Math.min(index, game.positions.length - 1)];
    const ply = index > 0 ? game.plies[index - 1] : undefined;
    const last: [number, number] | null = ply && ply.from >= 0 ? [ply.from, ply.to] : null;
    const rows = useMemo(() => {
        const r = [...game.info];
        if (game.ops) r.push(...game.ops);
        return r;
    }, [game]);
    const side = (
        <>
            <InfoTable rows={rows} labelOf={labelOf} />
            {game.lead && <div className={styles.noteBox}>{game.lead}</div>}
            {game.brokenAt && (
                <div className={styles.warn}>{t('preview.boardGame.chess.broken', { move: game.brokenAt.san, n: game.brokenAt.index + 1 })}</div>
            )}
        </>
    );
    return (
        <Stepper
            entries={entries}
            index={index}
            onIndex={setIndex}
            startLabel={t('preview.boardGame.start')}
            side={side}
            footer={index === entries.length && game.result ? <div className={styles.noteBox}>{game.result}</div> : undefined}
            caption={
                <div className={styles.toggleRow}>
                    <span className={styles.captured}>{pos.turn === 'w' ? t('preview.boardGame.chess.whiteToMove') : t('preview.boardGame.chess.blackToMove')}</span>
                    <button type="button" className={`ui-tab-btn${flipped ? ' is-active' : ''}`} aria-pressed={flipped}
                        aria-label={t('preview.boardGame.chess.flip')} title={t('preview.boardGame.chess.flip')} onClick={() => setFlipped((f) => !f)}>
                        <FlipVertical2 size={14} />
                    </button>
                </div>
            }
            board={<ChessBoard pos={pos} last={last} flipped={flipped} label={t('preview.boardGame.chess.board')} />}
        />
    );
};

export default ChessView;
