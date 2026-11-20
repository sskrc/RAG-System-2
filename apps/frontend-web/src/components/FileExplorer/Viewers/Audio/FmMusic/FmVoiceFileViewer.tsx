import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Music } from 'lucide-react';
import StatusPane from '../../../../common/StatusPane';
import { focusMediaPlayerRoot, MEDIA_SHORTCUT_ROOT_PROPS } from '../../Common/mediaShortcuts';
import FmAlgorithmDiagram from './FmAlgorithmDiagram';
import { envelopeShape } from './voiceFileEnvelope';
import { parseVoiceFile, type VoiceFile, type VoiceFileVoice, type VoiceOperator } from './voiceFileParse';
import type { VoiceFileFormat } from './voiceFileSniff';
import styles from './FmVoiceFileViewer.module.css';

// The viewer of a file that holds FM voices (`.opm` `.tfi` `.dmp` `.y12`: fm-music-viewer-f11-2026-11-20.md): the voice's parameters operator by operator, how the operators are
// joined, and a schematic of each operator's envelope. It plays nothing (no engine: the DX7/TX81Z engine of the `.syx` is a synthesizer of those two machines and takes no OPN
// or OPM voice). The words and the layout are the voice viewer's (FmVoiceViewer.tsx); the look is for the person to say.

interface FmVoiceFileViewerProps {
    format: VoiceFileFormat;
    song: Uint8Array;
    filename: string;
}

/** How many fields of a voice that were out of range the screen lists by name. */
const WARNINGS_LISTED = 8;
/** How many problems of a file the screen lists. */
const PROBLEMS_LISTED = 12;
const signed = (value: number): string => (value > 0 ? `+${value}` : String(value));

const FmVoiceFileViewer: React.FC<FmVoiceFileViewerProps> = ({ format, song, filename }) => {
    const { t } = useTranslation();
    const rootRef = useRef<HTMLDivElement>(null);
    const parsed = useMemo(() => parseVoiceFile(format, song), [format, song]);
    const [selected, setSelected] = useState(0);
    useEffect(() => focusMediaPlayerRoot(rootRef.current), []);

    if (!parsed.ok) return <StatusPane tone="error">{t(`preview.fmVoiceFiles.error.${parsed.reason}`)}</StatusPane>;
    const file = parsed.file;
    const voice = file.voices[Math.min(selected, file.voices.length - 1)];
    return (
        <div ref={rootRef} className={`vw-shell ${MEDIA_SHORTCUT_ROOT_PROPS.className}`} tabIndex={MEDIA_SHORTCUT_ROOT_PROPS.tabIndex}>
            <div className="vw-bar">
                <Music size={15} />
                <span className="vw-bar-title">{filename}</span>
            </div>
            <Problems file={file} />
            <div className={styles.body}>
                {file.voices.length > 1 && <VoiceList voices={file.voices} selected={selected} onChoose={setSelected} />}
                <div className={`vw-scroll ${styles.detail}`}>
                    <VoiceDetail file={file} voice={voice} />
                </div>
            </div>
        </div>
    );
};

const Problems: React.FC<{ file: VoiceFile }> = ({ file }) => {
    const { t } = useTranslation();
    if (file.problems.length === 0) return null;
    return (
        <ul className={styles.problems} aria-label={t('preview.fmVoiceFiles.problems')}>
            {file.problems.slice(0, PROBLEMS_LISTED).map((problem, i) => (
                <li key={i}>{t(`preview.fmVoiceFiles.problem.${problem.code}`, { line: problem.line })}</li>
            ))}
        </ul>
    );
};

const VoiceList: React.FC<{ voices: readonly VoiceFileVoice[]; selected: number; onChoose(index: number): void }> = ({ voices, selected, onChoose }) => {
    const { t } = useTranslation();
    return (
        <nav className={`vw-scroll ${styles.list}`} aria-label={t('preview.fmVoiceFiles.voiceList')}>
            <ul className={styles.voices}>
                {voices.map((voice, index) => (
                    <li key={index}>
                        <button type="button" className={`vw-row${index === selected ? ' is-active' : ''}`} aria-pressed={index === selected} onClick={() => onChoose(index)}>
                            <span className={`vw-row-count ${styles.voiceNumber}`}>{index + 1}</span>
                            <span className="vw-row-name">{voice.name || t('preview.fmVoiceFiles.unnamed')}</span>
                        </button>
                    </li>
                ))}
            </ul>
        </nav>
    );
};

const Fact: React.FC<{ k: string; children: React.ReactNode }> = ({ k, children }) => (
    <>
        <span className="vw-kv-key">{k}</span>
        <span className="vw-kv-value">{children}</span>
    </>
);

const VoiceDetail: React.FC<{ file: VoiceFile; voice: VoiceFileVoice }> = ({ file, voice }) => {
    const { t } = useTranslation();
    const warnings = voice.warnings;
    const hasDt2 = voice.ops.some((op) => op.dt2 !== null);
    const hasSsg = voice.ops.some((op) => op.ssg !== null);
    const headers = ['', 'AR', 'D1R', 'D2R', 'RR', 'D1L', 'TL', 'KS', 'MUL', 'DT', ...(hasDt2 ? ['DT2'] : []), 'AM', ...(hasSsg ? ['SSG-EG'] : [])];
    const cells = (op: VoiceOperator): (string | number)[] => [
        op.ar, op.d1r, op.d2r, op.rr, op.d1l, op.tl, op.ks, op.mul, signed(op.dt), ...(hasDt2 ? [op.dt2 ?? '-'] : []), op.am, ...(hasSsg ? [op.ssg === null ? '-' : op.ssg] : []),
    ];
    return (
        <section className={styles.section} aria-label={t('preview.fmVoiceFiles.voice')}>
            <h3 className={styles.heading}>{voice.name || t('preview.fmVoiceFiles.unnamed')}</h3>
            {warnings.length > 0 && (
                <p className={styles.warning} role="status">
                    {t('preview.fmVoiceFiles.warnings', { count: warnings.length, fields: warnings.slice(0, WARNINGS_LISTED).map((w) => w.field).join(', ') })}
                </p>
            )}
            <div className="vw-kv">
                <Fact k={t('preview.fmVoiceFiles.chip')}>{file.chip}</Fact>
                <Fact k="ALG">{voice.alg}</Fact>
                <Fact k="FB">{voice.fb}</Fact>
                {voice.ams !== null && <Fact k="AMS">{voice.ams}</Fact>}
                {voice.pms !== null && <Fact k={file.chip === 'YM2151' ? 'PMS' : 'FMS'}>{voice.pms}</Fact>}
                {voice.lfo && <Fact k="LFO">{`LFRQ ${voice.lfo.freq} AMD ${voice.lfo.amd} PMD ${voice.lfo.pmd} WF ${voice.lfo.wave} NFRQ ${voice.lfo.noise}`}</Fact>}
                {voice.channel && <Fact k="CH">{`PAN ${voice.channel.pan} SLOT ${voice.channel.slot} NE ${voice.channel.noise}`}</Fact>}
            </div>
            {file.operatorsNumbered ? (
                <>
                    <FmAlgorithmDiagram alg={voice.alg} fb={voice.fb} label={t('preview.fmVoiceFiles.algorithmLabel', { n: voice.alg })} />
                    <p className={styles.note}>{t(file.format === 'opm' ? 'preview.fmVoiceFiles.diagramNoteOpm' : 'preview.fmVoiceFiles.diagramNote')}</p>
                </>
            ) : (
                <p className={styles.note}>{t('preview.fmVoiceFiles.orderUnknown')}</p>
            )}
            <div className={styles.tableScroll}>
                <table className={`vw-table vw-table--numeric ${styles.table}`}>
                    <thead>
                        <tr>
                            {headers.map((h, i) => (
                                <th key={i} scope="col" className={styles.cell}>{h}</th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {voice.ops.map((op) => (
                            <tr key={op.label}>
                                <th scope="row" className={styles.cell}>{op.label}</th>
                                {cells(op).map((v, i) => (
                                    <td key={i} className={styles.cell}>{v}</td>
                                ))}
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            {file.format === 'tfi' || file.format === 'dmp' ? <p className={styles.note}>{t('preview.fmVoiceFiles.detuneNote')}</p> : null}
            <h3 className={styles.heading}>{t('preview.fmVoiceFiles.envelopes')}</h3>
            <ul className={styles.envelopes}>
                {voice.ops.map((op) => (
                    <Envelope key={op.label} op={op} />
                ))}
            </ul>
            <p className={styles.note}>{t('preview.fmVoiceFiles.envelopeNote')}</p>
            <p className={styles.note}>{t('preview.fmVoiceFiles.displayOnly')}</p>
        </section>
    );
};

const GRAPH_W = 120;
const GRAPH_H = 48;

const Envelope: React.FC<{ op: VoiceOperator }> = ({ op }) => {
    const { t } = useTranslation();
    const shape = envelopeShape(op);
    const point = (p: { x: number; y: number }) => `${(p.x * GRAPH_W).toFixed(2)},${((1 - p.y) * (GRAPH_H - 4) + 2).toFixed(2)}`;
    return (
        <li className={styles.envelope}>
            <svg className={styles.graph} viewBox={`0 0 ${GRAPH_W} ${GRAPH_H}`} role="img" aria-label={t('preview.fmVoiceFiles.envelopeLabel', { op: op.label })}>
                <line className={styles.keyOff} x1={shape.keyOff * GRAPH_W} x2={shape.keyOff * GRAPH_W} y1={0} y2={GRAPH_H} />
                <polyline className={styles.line} points={shape.points.map(point).join(' ')} />
            </svg>
            <span>{op.label}</span>
        </li>
    );
};

export default FmVoiceFileViewer;
