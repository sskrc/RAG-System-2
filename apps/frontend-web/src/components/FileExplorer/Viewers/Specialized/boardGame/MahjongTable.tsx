import React from 'react';
import { useTranslation } from 'react-i18next';
import { MAHJONG } from './palette';
import { WINDS, isRedTile, tileType, type MjFrame, type MjMeld, type MjRound, type Tile } from './mahjong';
import styles from './MahjongTable.module.css';

const KANJI = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];
const SUIT_MARK = ['萬', '筒', '索'];
const HONOR_COLOR = [MAHJONG.wind, MAHJONG.wind, MAHJONG.wind, MAHJONG.wind, MAHJONG.haku, MAHJONG.hatsu, MAHJONG.chun];

const TileView: React.FC<{ tile: Tile; small?: boolean; sideways?: boolean; dim?: boolean }> = ({ tile, small, sideways, dim }) => {
    const ty = tileType(tile);
    const red = isRedTile(tile);
    let main: string, mark = '', color: string, markColor: string = MAHJONG.manMark;
    if (ty >= 27) {
        main = ['東', '南', '西', '北', '白', '發', '中'][ty - 27];
        color = HONOR_COLOR[ty - 27];
    } else {
        const suit = Math.floor(ty / 9), n = ty % 9;
        main = suit === 0 ? KANJI[n] : String(n + 1);
        mark = SUIT_MARK[suit];
        color = suit === 0 ? MAHJONG.man : suit === 1 ? MAHJONG.pin : MAHJONG.sou;
        markColor = suit === 0 ? MAHJONG.manMark : color;
    }
    if (red) color = MAHJONG.red;
    return (
        <span
            className={`${styles.tile}${small ? ` ${styles.tileSmall}` : ''}${sideways ? ` ${styles.tileSide}` : ''}${dim ? ` ${styles.tileDim}` : ''}`}
            style={{ background: MAHJONG.tile, border: `1px solid ${MAHJONG.tileEdge}` }}
        >
            <span className={styles.tileMain} style={{ color }}>{main}</span>
            {mark && <span className={styles.tileSuit} style={{ color: markColor }}>{mark}</span>}
        </span>
    );
};

const MeldView: React.FC<{ meld: MjMeld }> = ({ meld }) => (
    <span className={styles.meldGroup}>
        {meld.tiles.map((t, i) => <TileView key={i} tile={t} small sideways={i === meld.called || (meld.kind === 'kakan' && i === meld.tiles.length - 1)} />)}
    </span>
);

interface MahjongTableProps {
    frame: MjFrame;
    round: MjRound;
    names: string[];
    label: string;
}

const MahjongTable: React.FC<MahjongTableProps> = ({ frame, round, names, label }) => {
    const { t } = useTranslation();
    return (
        <div className={styles.seats} role="group" aria-label={label}>
            <div className={styles.doraRow}>
                <span>{t('preview.boardGame.mahjong.dora')}</span>
                {frame.dora.map((d, i) => <TileView key={i} tile={d} small />)}
            </div>
            {[0, 1, 2, 3].map((p) => (
                <div key={p} className={`${styles.seat}${frame.actor === p ? ` ${styles.seatActive}` : ''}`}>
                    <div className={styles.seatHead}>
                        <span>{WINDS[(p - round.dealer + 4) % 4]}</span>
                        <span className={`ui-text-ellipsis ${styles.seatName}`}>{names[p] || t('preview.boardGame.mahjong.seat', { n: p + 1 })}</span>
                        {frame.riichi[p] && <span className={styles.riichiStick} style={{ background: MAHJONG.riichi }} title={t('preview.boardGame.mahjong.riichi')} />}
                        <span className={styles.seatScore}>{frame.scores[p]}</span>
                    </div>
                    <div className={`${styles.tiles} ${styles.tilesRow}`}>
                        {frame.hands[p].map((tile, i) => <TileView key={i} tile={tile} />)}
                        {frame.melds[p].map((m, i) => <MeldView key={i} meld={m} />)}
                    </div>
                    <div className={styles.river}>
                        {frame.rivers[p].map((r, i) => (
                            <span key={i} className={r.riichi ? styles.riverRiichi : undefined} style={r.riichi ? { outlineColor: MAHJONG.riichi } : undefined}>
                                <TileView tile={r.tile} small dim={r.called} />
                            </span>
                        ))}
                    </div>
                </div>
            ))}
        </div>
    );
};

export default MahjongTable;
