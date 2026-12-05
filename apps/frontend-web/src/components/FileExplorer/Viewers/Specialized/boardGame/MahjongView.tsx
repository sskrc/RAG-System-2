import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import MahjongTable from './MahjongTable';
import Stepper, { InfoTable } from './Stepper';
import type { MjFile, MjResult, MjRound } from './mahjong';
import styles from './MahjongView.module.css';

const LIMITS = ['', 'mangan', 'haneman', 'baiman', 'sanbaiman', 'yakuman'];

const ResultBox: React.FC<{ result: MjResult; names: string[]; round: MjRound }> = ({ result, names, round }) => {
    const { t } = useTranslation();
    const who = (p?: number) => (p === undefined ? '' : names[p] || t('preview.boardGame.mahjong.seat', { n: p + 1 }));
    return (
        <div className={styles.resultBox}>
            {result.kind === 'ryukyoku' ? (
                <strong>{result.ryukyoku ?? t('preview.boardGame.mahjong.draw')}</strong>
            ) : (
                <>
                    <strong>
                        {result.from === result.winner
                            ? t('preview.boardGame.mahjong.tsumo', { winner: who(result.winner) })
                            : t('preview.boardGame.mahjong.ron', { winner: who(result.winner), from: who(result.from) })}
                    </strong>
                    <span>
                        {[result.fu ? t('preview.boardGame.mahjong.fu', { fu: result.fu }) : '',
                            result.points ? t('preview.boardGame.mahjong.points', { n: result.points }) : '',
                            result.limit ? t(`preview.boardGame.mahjong.limit.${LIMITS[result.limit] ?? 'yakuman'}`) : '']
                            .filter(Boolean).join(' ')}
                    </span>
                    {result.yaku.length > 0 && (
                        <div className={styles.yakuList}>
                            {result.yaku.map((y, i) => (
                                <React.Fragment key={i}>
                                    <span>{y.name}</span>
                                    <span>{y.han !== undefined ? t('preview.boardGame.mahjong.han', { han: y.han }) : ''}</span>
                                </React.Fragment>
                            ))}
                        </div>
                    )}
                </>
            )}
            <span className={styles.captured}>
                {result.deltas.map((d, i) => `${WIND_OF(round, i)} ${d > 0 ? '+' : ''}${d}`).join('  ')}
            </span>
        </div>
    );
};

const WIND_OF = (round: MjRound, p: number) => ['東', '南', '西', '北'][(p - round.dealer + 4) % 4];

const MahjongView: React.FC<{ file: MjFile; round: MjRound; labelOf: (key: string) => string }> = ({ file, round, labelOf }) => {
    const { t } = useTranslation();
    const [index, setIndex] = useState(0);
    const frame = round.frames[Math.min(index, round.frames.length - 1)];
    return (
        <Stepper
            entries={round.entries}
            index={index}
            onIndex={setIndex}
            startLabel={t('preview.boardGame.mahjong.deal')}
            side={<InfoTable rows={[[labelOf('round'), `${round.title} ${round.sub}`], ...file.info]} labelOf={labelOf} />}
            footer={round.results.length > 0 && index === round.entries.length
                ? round.results.map((r, i) => <ResultBox key={i} result={r} names={file.names} round={round} />)
                : undefined}
            board={<MahjongTable frame={frame} round={round} names={file.names} label={t('preview.boardGame.mahjong.table')} />}
        />
    );
};

export default MahjongView;
