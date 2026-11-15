import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Music } from 'lucide-react';
import { useEventCallback } from '../../../../../hooks/useEventCallback';
import StatusPane from '../../../../common/StatusPane';
import { focusMediaPlayerRoot, MEDIA_SHORTCUT_ROOT_PROPS } from '../../Common/mediaShortcuts';
import FmAbout from './FmAbout';
import FmAlgorithmDiagram from './FmAlgorithmDiagram';
import FmNotices from './FmNotices';
import { FmSupersededError } from './fmPlayer';
import { useFmPlayer } from './useFmPlayer';
import { useFrameLoop, usePrefersReducedMotion } from './useFrameLoop';
import { DX7_ALGORITHMS } from './syxAlgorithms';
import { parseSyx, type SyxBank, type SyxProblem } from './syxParse';
import { decodeSyxState } from './syxState';
import type { Dx7Voice, SyxVoice, Tx81zVoice } from './syxVoice';
import type { FmEngineView } from './fmView';
import styles from './FmVoiceViewer.module.css';

// The voice viewer: the voices a `.syx` file holds, laid open (the bank's list, the voice's operators and how they are joined), and a keyboard to hear a voice
// by (fm-music-viewer-f14a-2026-11-15.md). The sound is made by the same player the songs use (a Worker, a Worklet, the clock of the context); what a song gives
// the engine is the bank, and what the keys give it are notes (`player.input`). Nothing starts by itself: the first key the person presses starts the context
// (the browser lets a context start only for such a gesture), and where there is no sound (plain HTTP as dev is) the keys still light and the screen says so.
// The look is the plainest that works: the person will say what it should be.

interface FmVoiceViewerProps {
    engine: FmEngineView;
    song: Uint8Array;
    filename: string;
    /** The engine's name in the bundle's notices (the registry row's `noticesId`). */
    noticesId?: string;
}

/** The keyboard: two octaves and a note, from C3 (MIDI 48). */
const FIRST_NOTE = 48;
const KEY_COUNT = 25;
const VELOCITY = 100;
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const BLACK = new Set([1, 3, 6, 8, 10]);
const noteName = (note: number): string => `${NOTE_NAMES[note % 12]}${Math.floor(note / 12) - 2}`;
const NO_NOTES: ReadonlySet<number> = new Set();
/** How many fields of a voice that were out of range the screen lists by name. */
const WARNINGS_LISTED = 8;

const sameNotes = (a: ReadonlySet<number>, b: readonly number[]): boolean => a.size === b.length && b.every((note) => a.has(note));

const FmVoiceViewer: React.FC<FmVoiceViewerProps> = ({ engine, song, filename, noticesId }) => {
    const { t } = useTranslation();
    const rootRef = useRef<HTMLDivElement>(null);
    const parsed = useMemo(() => parseSyx(song), [song]);
    const { player, snapshot } = useFmPlayer(engine.createEnvironment);
    const reducedMotion = usePrefersReducedMotion();
    const [selected, setSelected] = useState(0);
    // the keys the person holds (what the screen shows at once) and the keys the engine says it is sounding (what the speakers are given)
    const [pressed, setPressed] = useState<ReadonlySet<number>>(NO_NOTES);
    const [sounding, setSounding] = useState<ReadonlySet<number>>(NO_NOTES);
    const held = useRef(new Map<number, string>());

    useEffect(() => {
        if (!player || !parsed.ok) return;
        player.load(song, []).catch((error: unknown) => {
            // a player ended in the middle (a screen unmounted, or React's second pass) refuses its load as superseded, which is not a failure; anything else is in the snapshot
            if (error instanceof FmSupersededError) return;
        });
    }, [player, song, parsed.ok]);

    // the keys the engine holds, as of the block the speakers are playing
    useFrameLoop(() => {
        const block = player?.frameState();
        const words = block?.state;
        if (!words) return;
        const state = decodeSyxState(words);
        setSounding((previous) => (sameNotes(previous, state.held) ? previous : new Set(state.held)));
    }, reducedMotion);

    useEffect(() => focusMediaPlayerRoot(rootRef.current), []);

    // A key is let go by its pointer's release, and a release can be lost: the window loses focus, the tab goes away, the keys are disabled under a finger. A note that is
    // never let go sounds for ever (the voice's envelope is held by the key), so each of those lets all of them go.
    const releaseAll = useCallback(() => {
        if (held.current.size === 0) return;
        held.current.clear();
        setPressed(NO_NOTES);
        player?.input({ kind: 'all-off' });
    }, [player]);
    useEffect(() => {
        const onHidden = () => {
            if (document.visibilityState === 'hidden') releaseAll();
        };
        window.addEventListener('blur', releaseAll);
        window.addEventListener('pagehide', releaseAll);
        document.addEventListener('visibilitychange', onHidden);
        return () => {
            window.removeEventListener('blur', releaseAll);
            window.removeEventListener('pagehide', releaseAll);
            document.removeEventListener('visibilitychange', onHidden);
        };
    }, [releaseAll]);

    // The engine plays the first voice when it has loaded the bank; if the screen has another one chosen by then (the bank was loaded again), the engine is told which
    const info = snapshot?.info ?? null;
    const resendVoice = useEventCallback(() => {
        if (player && info && selected > 0) player.input({ kind: 'voice', index: selected });
    });
    useEffect(() => {
        resendVoice();
    }, [info, resendVoice]);
    const ready = snapshot !== null && (snapshot.status === 'ready' || snapshot.status === 'playing' || snapshot.status === 'paused');
    // the keys go disabled (the engine failed, a new bank is loading) under a finger that never gets to let go: the screen lets go of them now, the engine is told after
    if (!ready && pressed.size > 0) setPressed(NO_NOTES);
    useEffect(() => {
        if (!ready && held.current.size > 0) {
            held.current.clear();
            player?.input({ kind: 'all-off' });
        }
    }, [ready, player]);

    if (!parsed.ok) return <StatusPane tone="error">{t(`preview.fmVoices.error.${parsed.reason}`)}</StatusPane>;
    const bank = parsed.bank;
    const voice = bank.voices[Math.min(selected, bank.voices.length - 1)].voice;

    const choose = (index: number) => {
        setSelected(index);
        // the keys that were held are let go by the engine (a new voice is written over them)
        held.current.clear();
        setPressed(NO_NOTES);
        player?.input({ kind: 'voice', index });
    };
    const press = (note: number, by: string) => {
        if (!player || !ready || held.current.has(note)) return;
        held.current.set(note, by);
        setPressed(new Set(held.current.keys()));
        // the click or the key is the gesture that lets the context start; a context that cannot start leaves the run silent, which the notice says
        player.play().catch(() => undefined);
        player.input({ kind: 'note-on', note, velocity: VELOCITY });
    };
    const release = (note: number, by: string) => {
        if (held.current.get(note) !== by) return;
        held.current.delete(note);
        setPressed(new Set(held.current.keys()));
        player?.input({ kind: 'note-off', note });
    };

    return (
        <div ref={rootRef} className={`vw-shell ${MEDIA_SHORTCUT_ROOT_PROPS.className}`} tabIndex={MEDIA_SHORTCUT_ROOT_PROPS.tabIndex}>
            <div className="vw-bar">
                <Music size={15} />
                <span className="vw-bar-title">{filename}</span>
            </div>
            {snapshot && <FmNotices snapshot={snapshot} rhythm="none" rhythmRefused={null} rhythmUsed={false} companionProblems={[]} companionsPending={false} />}
            <Problems problems={bank.problems} />
            <div className={styles.body}>
                <VoiceList bank={bank} selected={selected} disabled={!ready} onChoose={choose} />
                <div className={`vw-scroll ${styles.detail}`}>
                    <VoiceDetail voice={voice} family={bank.family} />
                    <section className={styles.section} aria-label={t('preview.fmVoices.keyboard')}>
                        <h3 className={styles.heading}>{t('preview.fmVoices.keyboard')}</h3>
                        <p className={styles.note}>{ready ? t('preview.fmVoices.keyboardHint') : t('preview.fmVoices.keyboardWaiting')}</p>
                        <Keyboard disabled={!ready} pressed={pressed} sounding={sounding} onPress={press} onRelease={release} />
                        <p className={styles.note}>{t(bank.family === 'dx7' ? 'preview.fmVoices.approximate6' : 'preview.fmVoices.approximate4')}</p>
                    </section>
                    <FmAbout engineId={noticesId ?? engine.id} />
                </div>
            </div>
        </div>
    );
};

const Problems: React.FC<{ problems: readonly SyxProblem[] }> = ({ problems }) => {
    const { t } = useTranslation();
    if (problems.length === 0) return null;
    return (
        <ul className={styles.problems} aria-label={t('preview.fmVoices.problems')}>
            {problems.slice(0, 12).map((problem, i) => (
                <li key={i}>{t(`preview.fmVoices.problem.${problem.code}`, { offset: problem.offset })}</li>
            ))}
        </ul>
    );
};

const VoiceList: React.FC<{ bank: SyxBank; selected: number; disabled: boolean; onChoose(index: number): void }> = ({ bank, selected, disabled, onChoose }) => {
    const { t } = useTranslation();
    const rows: React.ReactNode[] = [];
    let message = -1;
    bank.voices.forEach((entry, index) => {
        if (entry.message !== message) {
            message = entry.message;
            const info = bank.messages[message];
            rows.push(
                <li key={`bank-${message}`} className={styles.bank}>
                    {t('preview.fmVoices.bank', { n: message + 1, channel: info.channel })}
                    {info.checksumOk ? '' : ` · ${t('preview.fmVoices.checksumBad')}`}
                </li>,
            );
        }
        rows.push(
            <li key={index}>
                <button type="button" className={`vw-row${index === selected ? ' is-active' : ''}`} aria-pressed={index === selected} disabled={disabled} onClick={() => onChoose(index)}>
                    <span className={`vw-row-count ${styles.voiceNumber}`}>{entry.slot + 1}</span>
                    <span className="vw-row-name">{entry.voice.name || t('preview.fmVoices.unnamed')}</span>
                </button>
            </li>,
        );
    });
    return (
        <nav className={`vw-scroll ${styles.list}`} aria-label={t('preview.fmVoices.voiceList')}>
            <ul className={styles.voices}>{rows}</ul>
        </nav>
    );
};

const Fact: React.FC<{ k: string; children: React.ReactNode }> = ({ k, children }) => (
    <>
        <span className="vw-kv-key">{k}</span>
        <span className="vw-kv-value">{children}</span>
    </>
);

const LFO_WAVES_6 = ['TRI', 'SAW↓', 'SAW↑', 'SQR', 'SIN', 'S/H'];
const LFO_WAVES_4 = ['SAW', 'SQR', 'TRI', 'S/H'];

const VoiceDetail: React.FC<{ voice: SyxVoice; family: SyxBank['family'] }> = ({ voice, family }) => {
    const { t } = useTranslation();
    const warnings = voice.warnings;
    return (
        <section className={styles.section} aria-label={t('preview.fmVoices.voice')}>
            <h3 className={styles.heading}>{voice.name || t('preview.fmVoices.unnamed')}</h3>
            {warnings.length > 0 && (
                <p className={styles.warning} role="status">
                    {t('preview.fmVoices.warnings', { count: warnings.length, fields: warnings.slice(0, WARNINGS_LISTED).map((w) => w.field).join(', ') })}
                </p>
            )}
            {family === 'dx7' ? <Dx7Detail voice={voice as Dx7Voice} /> : <Tx81zDetail voice={voice as Tx81zVoice} />}
        </section>
    );
};

const names = (ops: readonly number[]): string => ops.map((n) => `OP${n}`).join(' ');

const Dx7Detail: React.FC<{ voice: Dx7Voice }> = ({ voice }) => {
    const { t } = useTranslation();
    const algorithm = DX7_ALGORITHMS[voice.algorithm] ?? DX7_ALGORITHMS[0];
    return (
        <>
            <div className="vw-kv">
                <Fact k="ALG">{voice.algorithm + 1}</Fact>
                <Fact k="FB">{voice.feedback}</Fact>
                <Fact k="TRANSPOSE">{voice.transpose - 24}</Fact>
                <Fact k="LFO">{`${LFO_WAVES_6[voice.lfo.wave] ?? voice.lfo.wave} ${voice.lfo.speed}/${voice.lfo.delay}/${voice.lfo.pitchDepth}/${voice.lfo.ampDepth}`}</Fact>
                <Fact k="PMS">{voice.pitchSensitivity}</Fact>
            </div>
            <p className={styles.note}>{t('preview.fmVoices.carriers', { ops: names(algorithm.carriers) })}</p>
            <p className={styles.note}>
                {t('preview.fmVoices.modulation', { edges: algorithm.edges.map(([from, to]) => `OP${from} → OP${to}`).join(', ') || '—' })}
                {' · '}
                {t('preview.fmVoices.feedbackFrom', { from: `OP${algorithm.feedback[0]}`, to: `OP${algorithm.feedback[1]}` })}
            </p>
            <p className={styles.note}>{`PEG ${voice.pitchRates.join('/')}  ${voice.pitchLevels.join('/')}`}</p>
            <div className={styles.tableScroll}>
                <table className={`vw-table vw-table--numeric ${styles.table}`}>
                    <thead>
                        <tr>
                            {['', 'OUT', 'MODE', 'CRS', 'FINE', 'DET', 'R1', 'R2', 'R3', 'R4', 'L1', 'L2', 'L3', 'L4', 'KVS', 'AMS', 'RS', 'BP', 'LD', 'RD', 'LC', 'RC'].map((h) => (
                                <th key={h} scope="col" className={styles.cell}>{h}</th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {[...voice.operators].reverse().map((op) => (
                            <tr key={op.number}>
                                <th scope="row" className={styles.cell}>{`OP${op.number}`}</th>
                                {[op.level, op.mode === 'fixed' ? 'FIX' : 'RAT', op.coarse, op.fine, op.detune - 7, ...op.rates, ...op.levels, op.velocity, op.ams, op.rateScaling, op.breakPoint, op.leftDepth, op.rightDepth, op.leftCurve, op.rightCurve].map((v, i) => (
                                    <td key={i} className={styles.cell}>{v}</td>
                                ))}
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </>
    );
};

const Tx81zDetail: React.FC<{ voice: Tx81zVoice }> = ({ voice }) => {
    const { t } = useTranslation();
    return (
        <>
            <div className="vw-kv">
                <Fact k="ALG">{voice.algorithm + 1}</Fact>
                <Fact k="FB">{voice.feedback}</Fact>
                <Fact k="TRANSPOSE">{voice.transpose - 24}</Fact>
                <Fact k="LFO">{`${LFO_WAVES_4[voice.lfo.wave] ?? voice.lfo.wave} ${voice.lfo.speed}/${voice.lfo.delay}/${voice.lfo.pitchDepth}/${voice.lfo.ampDepth}`}</Fact>
                <Fact k="PMS/AMS">{`${voice.pitchSensitivity}/${voice.ampSensitivity}`}</Fact>
                <Fact k="REV">{voice.reverb}</Fact>
            </div>
            <FmAlgorithmDiagram alg={voice.algorithm} fb={voice.feedback} label={t('preview.fmVoices.algorithmLabel', { n: voice.algorithm + 1 })} />
            <p className={styles.note}>{t('preview.fmVoices.diagramNote4')}</p>
            <div className={styles.tableScroll}>
                <table className={`vw-table vw-table--numeric ${styles.table}`}>
                    <thead>
                        <tr>
                            {['', 'OUT', 'AR', 'D1R', 'D2R', 'RR', 'D1L', 'CRS', 'DET', 'FINE', 'WAVE', 'FIX', 'FIXRG', 'SHFT', 'KVS', 'EBS', 'LS', 'RS', 'AME'].map((h) => (
                                <th key={h} scope="col" className={styles.cell}>{h}</th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {[...voice.operators].sort((a, b) => a.number - b.number).map((op) => (
                            <tr key={op.number}>
                                <th scope="row" className={styles.cell}>{`OP${op.number}`}</th>
                                {[op.level, op.ar, op.d1r, op.d2r, op.rr, op.d1l, op.coarse, op.detune - 3, op.fine, op.wave, op.fixed ? 'ON' : '-', op.fixedRange, op.egShift, op.velocity, op.egBias, op.levelScaling, op.rateScaling, op.ame ? 'ON' : '-'].map((v, i) => (
                                    <td key={i} className={styles.cell}>{v}</td>
                                ))}
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </>
    );
};

interface KeyboardProps {
    disabled: boolean;
    pressed: ReadonlySet<number>;
    sounding: ReadonlySet<number>;
    onPress(note: number, by: string): void;
    onRelease(note: number, by: string): void;
}

const Keyboard: React.FC<KeyboardProps> = ({ disabled, pressed, sounding, onPress, onRelease }) => {
    const notes = Array.from({ length: KEY_COUNT }, (_, i) => FIRST_NOTE + i);
    const whiteCount = notes.filter((n) => !BLACK.has(n % 12)).length;
    // the keys are laid by their place: a white key is one of `whiteCount` equal parts of the width, a black one sits on the line between two whites
    const part = 100 / whiteCount;
    let white = 0;
    return (
        <div className={styles.keyboard} role="group" aria-label={noteName(FIRST_NOTE)}>
            {notes.map((note) => {
                const black = BLACK.has(note % 12);
                const place = black ? { left: `${white * part - part * 0.3}%`, width: `${part * 0.6}%` } : { left: `${white++ * part}%`, width: `${part}%` };
                const on = pressed.has(note) || sounding.has(note);
                return (
                    <button
                        key={note}
                        type="button"
                        disabled={disabled}
                        aria-pressed={on}
                        aria-label={noteName(note)}
                        title={noteName(note)}
                        className={`${styles.key} ${black ? styles.black : styles.white}${on ? ` ${styles.on}` : ''}`}
                        style={place}
                        onPointerDown={(event) => {
                            event.currentTarget.setPointerCapture?.(event.pointerId);
                            onPress(note, `pointer-${event.pointerId}`);
                        }}
                        onPointerUp={(event) => onRelease(note, `pointer-${event.pointerId}`)}
                        onPointerCancel={(event) => onRelease(note, `pointer-${event.pointerId}`)}
                        onLostPointerCapture={(event) => onRelease(note, `pointer-${event.pointerId}`)}
                        onKeyDown={(event) => {
                            if ((event.key === 'Enter' || event.key === ' ') && !event.repeat) {
                                event.preventDefault();
                                onPress(note, 'key');
                            }
                        }}
                        onKeyUp={(event) => {
                            if (event.key === 'Enter' || event.key === ' ') onRelease(note, 'key');
                        }}
                        onBlur={() => onRelease(note, 'key')}
                    />
                );
            })}
        </div>
    );
};

export default FmVoiceViewer;
