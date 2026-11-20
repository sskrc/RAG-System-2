import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Copy, Download } from 'lucide-react';
import { copyTextToClipboard } from '../../../../../utils/clipboard';
import FmAlgorithmDiagram from './FmAlgorithmDiagram';
import { algorithmOf } from './fmAlgorithms';
import { oneLine, savedStem, saveText } from './saveFile';
import { toneToPmdMml, toneToVopm, tonesToOpmFile } from './fmToneFormats';
import type { FmBlockState, FmPlayer } from './fmPlayer';
import type { FmChannelSpec, FmEngineView, FmFourOpTone, FmFrameView, FmSsgTone, FmToneRead, FmTwoOpTone } from './fmView';
import styles from './FmTonePanel.module.css';

// The tone panel: what a channel sounds with now (a four-operator tone's operators and algorithm, or an SSG
// channel's envelope), and the tones the song file holds. The live part follows the player a few times a second;
// it is the chip's own state, so what is shown is what is being played, not only what the file says.

export type ToneFocus = { kind: 'channel'; id: string } | { kind: 'song'; index: number };

interface FmTonePanelProps {
    player: FmPlayer;
    engine: FmEngineView;
    channels: readonly FmChannelSpec[];
    songTones: readonly FmFourOpTone[];
    focus: ToneFocus;
    filename: string;
    onFocusSong(index: number): void;
    /** A copy was tried (plain HTTP makes a field to copy from and removes it, which takes the focus with it): the viewer takes the focus back. */
    onCopied(): void;
}

const LIVE_INTERVAL_MS = 250;
const OPERATOR_COLUMNS = ['ar', 'dr', 'sr', 'rr', 'sl', 'tl', 'ks', 'ml', 'dt', 'am'] as const;

const OperatorTable: React.FC<{ tone: FmFourOpTone }> = ({ tone }) => {
    const { t } = useTranslation();
    return (
        <div className={styles.tableScroll}>
            <table className={`vw-table vw-table--numeric ${styles.table}`}>
                <thead>
                    <tr>
                        <th scope="col" className={styles.cell}>{t('preview.fmMusic.tone.operator')}</th>
                        {OPERATOR_COLUMNS.map((column) => <th key={column} scope="col" className={styles.cell}>{column.toUpperCase()}</th>)}
                    </tr>
                </thead>
                <tbody>
                    {tone.ops.map((op, i) => (
                        <tr key={i}>
                            <th scope="row" className={styles.cell}>{`OP${i + 1}`}</th>
                            {OPERATOR_COLUMNS.map((column) => <td key={column} className={styles.cell}>{op[column]}</td>)}
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
};

const SsgTable: React.FC<{ tone: FmSsgTone }> = ({ tone }) => {
    const { t } = useTranslation();
    const labels = tone.newEnvelope ? ['AR', 'DR', 'SR', 'RR'] : ['AL', 'DR', 'SR', 'RR'];
    return (
        <div className={`vw-kv ${styles.kv}`}>
            {labels.map((label, i) => (
                <React.Fragment key={label}>
                    <span className="vw-kv-key">{label}</span>
                    <span className="vw-kv-value">{tone.envelope[i]}</span>
                </React.Fragment>
            ))}
            {tone.newEnvelope && (
                <>
                    <span className="vw-kv-key">SL</span>
                    <span className="vw-kv-value">{tone.sl}</span>
                </>
            )}
            <span className="vw-kv-key">{t('preview.fmMusic.tone.ssgVolume')}</span>
            <span className="vw-kv-value">{tone.volume}</span>
            <span className="vw-kv-key">{t('preview.fmMusic.tone.ssgPeriod')}</span>
            <span className="vw-kv-value">{tone.period}</span>
            <span className="vw-kv-key">{t('preview.fmMusic.tone.ssgMixer')}</span>
            <span className="vw-kv-value">{[tone.tone ? t('preview.fmMusic.tone.ssgTone') : '', tone.noise ? t('preview.fmMusic.tone.ssgNoise') : ''].filter(Boolean).join(' + ') || '-'}</span>
        </div>
    );
};

const TWO_OP_COLUMNS = ['am', 'vib', 'eg', 'ksr', 'mult', 'ksl', 'tl', 'ar', 'dr', 'sl', 'rr', 'ws'] as const;

/** A two-operator tone (OPLL, OPL): rebuilt from the chip's registers, as the file holds none. The OPLL's carrier has no total level of its own. */
const TwoOpTable: React.FC<{ tone: FmTwoOpTone }> = ({ tone }) => {
    const { t } = useTranslation();
    const names = ['MOD', 'CAR'];
    return (
        <div className={styles.block}>
            <div className={`vw-kv ${styles.kv}`}>
                {tone.instrument !== null && (
                    <>
                        <span className="vw-kv-key">{t('preview.fmMusic.tone.instrument')}</span>
                        <span className="vw-kv-value">{tone.instrument === 0 ? t('preview.fmMusic.tone.instrumentCustom') : tone.instrument}</span>
                    </>
                )}
                <span className="vw-kv-key">FB</span>
                <span className="vw-kv-value">{tone.fb}</span>
                {tone.connection !== null && (
                    <>
                        <span className="vw-kv-key">{t('preview.fmMusic.tone.connection')}</span>
                        <span className="vw-kv-value">{tone.connection}</span>
                    </>
                )}
            </div>
            <div className={styles.tableScroll}>
                <table className={`vw-table vw-table--numeric ${styles.table}`}>
                    <thead>
                        <tr>
                            <th scope="col" className={styles.cell}>{t('preview.fmMusic.tone.operator')}</th>
                            {TWO_OP_COLUMNS.map((column) => <th key={column} scope="col" className={styles.cell}>{column.toUpperCase()}</th>)}
                        </tr>
                    </thead>
                    <tbody>
                        {tone.ops.map((op, i) => (
                            <tr key={names[i]}>
                                <th scope="row" className={styles.cell}>{names[i]}</th>
                                {TWO_OP_COLUMNS.map((column) => <td key={column} className={styles.cell}>{tone.chip === 'opll' && i === 1 && column === 'tl' ? '-' : op[column]}</td>)}
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </div>
    );
};

/** The live read of the selected channel, a few times a second. The state is replaced only when the numbers differ. */
function useLiveTone(player: FmPlayer, engine: FmEngineView, channelId: string | null): { tone: FmToneRead | null; frame: FmFrameView | null } {
    const [live, setLive] = useState<{ key: string; tone: FmToneRead | null; frame: FmFrameView | null }>({ key: '', tone: null, frame: null });
    useEffect(() => {
        const cache = new WeakMap<FmBlockState, FmFrameView>();
        const read = () => {
            const snapshot = player.getSnapshot();
            const block = snapshot.engine && snapshot.status !== 'idle' && snapshot.status !== 'loading' ? player.frameState() : null;
            let frame: FmFrameView | null = null;
            if (block && snapshot.engine) {
                frame = cache.get(block) ?? engine.decode(block, snapshot.engine);
                cache.set(block, frame);
            }
            const tone = channelId && frame ? frame.tones[channelId] ?? null : null;
            const used = frame ? engine.channels.filter((spec) => frame.channels[spec.id]?.active).map((spec) => `${spec.id}:${frame.channels[spec.id].tone}`).join(',') : '';
            const key = `${JSON.stringify(tone)}|${used}`;
            setLive((prev) => (prev.key === key ? prev : { key, tone, frame }));
        };
        read();
        const timer = setInterval(read, LIVE_INTERVAL_MS);
        return () => clearInterval(timer);
    }, [player, engine, channelId]);
    return live;
}

const FmTonePanel: React.FC<FmTonePanelProps> = ({ player, engine, channels, songTones, focus, filename, onFocusSong, onCopied }) => {
    const { t } = useTranslation();
    const channelId = focus.kind === 'channel' ? focus.id : null;
    const live = useLiveTone(player, engine, channelId);
    const spec = channelId ? channels.find((one) => one.id === channelId) ?? null : null;

    const shown: FmToneRead | null = focus.kind === 'song' ? songTones[focus.index] ?? null : live.tone;
    const fourOp = shown?.kind === 'fm4' ? shown : null;
    const number = fourOp ? fourOp.number ?? 0 : 0;
    const heading = focus.kind === 'song'
        ? t('preview.fmMusic.tone.songTone', { number: songTones[focus.index]?.number ?? focus.index })
        : t('preview.fmMusic.tone.channelTone', { channel: spec?.label ?? '' });

    const [copied, setCopied] = useState<'pmd' | 'vopm' | null>(null);
    const copy = (format: 'pmd' | 'vopm') => {
        if (!fourOp) return;
        const text = format === 'pmd' ? toneToPmdMml(fourOp, number) : toneToVopm(fourOp, number);
        void copyTextToClipboard(text).then((ok) => {
            setCopied(ok ? format : null);
            onCopied();
        });
    };
    const saveOpm = () => {
        const entries = songTones.map((tone) => ({ tone, name: `${oneLine(filename)} #${tone.number ?? 0}` }));
        saveText(`${savedStem(filename, 'tones')}.opm`, tonesToOpmFile(entries));
    };

    const using = (tone: FmFourOpTone): string[] => {
        const frame = live.frame;
        if (!frame || tone.number === null) return [];
        return engine.channelsUsingTone(frame, tone.number).map((id) => channels.find((one) => one.id === id)?.label ?? id);
    };

    return (
        <div className={styles.panel}>
            <div className="vw-section">{heading}</div>
            {fourOp && (
                <div className={styles.block}>
                    <div className={styles.facts}>
                        <FmAlgorithmDiagram alg={fourOp.alg} fb={fourOp.fb} label={t('preview.fmMusic.tone.algorithmLabel', { alg: fourOp.alg, carriers: algorithmOf(fourOp.alg).carriers.map((op) => `OP${op}`).join(' ') })} />
                        <div className={`vw-kv ${styles.kv}`}>
                            <span className="vw-kv-key">ALG</span>
                            <span className="vw-kv-value">{fourOp.alg}</span>
                            <span className="vw-kv-key">FB</span>
                            <span className="vw-kv-value">{fourOp.fb}</span>
                            {fourOp.number !== null && (
                                <>
                                    <span className="vw-kv-key">{t('preview.fmMusic.tone.number')}</span>
                                    <span className="vw-kv-value">{fourOp.number}</span>
                                </>
                            )}
                        </div>
                    </div>
                    <OperatorTable tone={fourOp} />
                    <pre className={`vw-code ${styles.mml}`} aria-label={t('preview.fmMusic.tone.mmlLabel')}>{toneToPmdMml(fourOp, number)}</pre>
                    <div className={styles.actions}>
                        <button type="button" className="ui-secondary-action ui-action-segment" onClick={() => copy('pmd')}>
                            <Copy size={13} /> {copied === 'pmd' ? t('preview.fmMusic.tone.copied') : t('preview.fmMusic.tone.copyMml')}
                        </button>
                        <button type="button" className="ui-secondary-action ui-action-segment" onClick={() => copy('vopm')}>
                            <Copy size={13} /> {copied === 'vopm' ? t('preview.fmMusic.tone.copied') : t('preview.fmMusic.tone.copyVopm')}
                        </button>
                    </div>
                </div>
            )}
            {shown?.kind === 'ssg' && <SsgTable tone={shown} />}
            {shown?.kind === 'op2' && <TwoOpTable tone={shown} />}
            {shown === null && <p className="vw-note">{spec && (spec.group === 'rhythm' || spec.group === 'adpcm' || spec.group === 'ppz' || spec.group === 'wave') ? t('preview.fmMusic.tone.noneForChannel', { channel: spec.label }) : t('preview.fmMusic.tone.waiting')}</p>}

            <div className="vw-section">{t('preview.fmMusic.tone.songTones', { count: songTones.length })}</div>
            {songTones.length === 0 ? (
                <p className="vw-note">{t('preview.fmMusic.tone.noSongTones')}</p>
            ) : (
                <ul className={styles.toneList}>
                    {songTones.map((tone, i) => {
                        const users = using(tone);
                        const selected = focus.kind === 'song' && focus.index === i;
                        return (
                            <li key={i}>
                                <button type="button" className={`vw-row${selected ? ' is-active' : ''}`} aria-pressed={selected} onClick={() => onFocusSong(i)}>
                                    <span className="vw-row-name">{t('preview.fmMusic.tone.toneRow', { number: tone.number ?? i, alg: tone.alg, fb: tone.fb })}</span>
                                    {users.length > 0 && <span className="vw-row-count">{users.join(' ')}</span>}
                                </button>
                            </li>
                        );
                    })}
                </ul>
            )}
            {songTones.length > 0 && (
                <div className={styles.actions}>
                    <button type="button" className="ui-secondary-action ui-action-segment" onClick={saveOpm}>
                        <Download size={13} /> {t('preview.fmMusic.tone.saveOpm')}
                    </button>
                </div>
            )}
        </div>
    );
};

export default FmTonePanel;
