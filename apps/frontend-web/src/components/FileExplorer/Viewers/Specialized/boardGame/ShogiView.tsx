import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import ShogiBoard from './ShogiBoard';
import Stepper, { InfoTable } from './Stepper';
import { replay, shogiEntries, type ShogiRecord } from './shogi';
import styles from './ShogiView.module.css';

const ShogiView: React.FC<{ rec: ShogiRecord; labelOf: (key: string) => string }> = ({ rec, labelOf }) => {
    const { t } = useTranslation();
    const [index, setIndex] = useState(0);
    const positions = useMemo(() => replay(rec), [rec]);
    const entries = useMemo(() => shogiEntries(rec), [rec]);
    const pos = positions[Math.min(index, positions.length - 1)];
    const move = index > 0 ? rec.moves[index - 1] : undefined;
    const side = (
        <>
            <InfoTable rows={rec.info} labelOf={labelOf} />
            {rec.comment && index === 0 && <div className={styles.noteBox}>{rec.comment}</div>}
            {rec.variations > 0 && <div className={styles.captured}>{t('preview.boardGame.shogi.variations', { n: rec.variations })}</div>}
            {rec.brokenAt && <div className={styles.warn}>{t('preview.boardGame.shogi.broken', { move: rec.brokenAt.text, n: rec.brokenAt.index + 1 })}</div>}
        </>
    );
    return (
        <Stepper
            entries={entries}
            index={index}
            onIndex={setIndex}
            startLabel={t('preview.boardGame.start')}
            side={side}
            caption={<span className={styles.captured}>{pos.turn === 0 ? t('preview.boardGame.shogi.senteToMove') : t('preview.boardGame.shogi.goteToMove')}</span>}
            footer={rec.ending && index === entries.length ? <div className={styles.noteBox}>{rec.ending}</div> : undefined}
            board={<ShogiBoard pos={pos} last={move ? move.to : null} label={t('preview.boardGame.shogi.board')} />}
        />
    );
};

export default ShogiView;
