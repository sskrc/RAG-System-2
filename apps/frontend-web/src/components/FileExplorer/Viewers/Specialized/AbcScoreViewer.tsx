import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { AlertCircle } from 'lucide-react';
import ScoreView from '../Audio/ScoreView';
import ScoreTabs, { type ScoreTab } from '../Audio/ScoreTabs';
import ScorePlayback from '../Audio/ScorePlayback';
import TextEditor from '../Code/TextEditor';
import type { TextChangeMeta } from '../Code/CollaborativeMonacoEditor';
import { useTextFileSave } from '../Code/useTextFileSave';
import type { ViewerBytesProps, ViewerFileProps } from '../Registry';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';
import type { ScoreProblem, ScoreRender, ScoreSummary } from '../../../../types/api.generated';
import { useScoreRender, type ScoreRenderFailure } from './abcScore/useScoreRender';
import styles from './AbcScoreViewer.module.css';
import { useContentUrl } from '../Common/ShareContext';

/** The longest score the server draws, for the words of a refusal (`SCORE_MAX_CHARS`). */
const MAX_SCORE_CHARS = 64_000;

/** `M:SS`. */
const clock = (seconds: number) => {
    const whole = Math.max(0, Math.round(seconds));
    return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
};

/** What the score is, in one line: bars, key, meter, tempo, length, sections, chords. */
const SummaryLine: React.FC<{ summary: ScoreSummary }> = ({ summary }) => {
    const { t } = useTranslation();
    const sections = summary.sections
        .map((section) => (section.name
            ? t('preview.abcScore.section', { name: section.name, bars: section.bars })
            : t('preview.abcScore.sectionUnnamed', { bars: section.bars })))
        .join('・');
    const parts = [
        t('preview.abcScore.bars', { count: summary.bars }),
        t('preview.abcScore.key', { key: summary.key }),
        t('preview.abcScore.meter', { meter: summary.meter }),
        t('preview.abcScore.tempo', { bpm: summary.tempo_bpm }),
        t('preview.abcScore.length', { time: clock(summary.nominal_seconds) }),
        t('preview.abcScore.sections', { list: sections }),
        summary.chords.length > 0 ? t('preview.abcScore.chords', { list: summary.chords.join(' ') }) : t('preview.abcScore.noChords'),
    ];
    return <div className={`vw-note vw-note--ruled ${styles.summary}`}>{parts.join(' · ')}</div>;
};

/** Where a problem is: its line, and its voice and bar. */
const problemPlace = (problem: ScoreProblem, t: TFunction) => {
    const place: string[] = [];
    if (problem.line !== null) place.push(t('preview.abcScore.problemLine', { line: problem.line }));
    if (problem.voice !== null && problem.bar !== null) place.push(t('preview.abcScore.problemBar', { voice: problem.voice, bar: problem.bar }));
    else if (problem.voice !== null) place.push(problem.voice);
    return place.join(' · ');
};

/** Why the server drew nothing, in words; `null` when it did. */
const failureText = (failure: ScoreRenderFailure | null, t: TFunction) => {
    if (failure === 'tooLong') return t('preview.abcScore.tooLong', { max: MAX_SCORE_CHARS.toLocaleString() });
    if (failure === 'failed') return t('preview.abcScore.failed');
    return null;
};

interface AbcScoreViewerProps extends ViewerFileProps, ViewerBytesProps {
    readOnly?: boolean;
    onDirtyStateChange?: (dirty: boolean) => void;
    registerSaveHandler?: (handler: () => Promise<boolean>) => () => void;
}

/**
 * A score in ABC notation, YuE2's dialect (yue2-music-backends-2026-10-29.md
 * §6): drawn, played and edited in the MusicXML viewer's three tabs. The
 * server reads the text (`useScoreRender`) and answers the MusicXML they
 * draw and play, a summary, or the problems with their lines; the text in
 * the editor is drawn as it is typed, before it is saved.
 */
const AbcScoreViewer: React.FC<AbcScoreViewerProps> = ({
    fileUuid,
    filename,
    shareToken,
    bytes,
    readOnly = false,
    onDirtyStateChange,
    registerSaveHandler,
}) => {
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const { t } = useTranslation();
    const [tab, setTab] = useState<ScoreTab>('score');
    const [text, setText] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState<string | null>(null);
    // Bytes in hand are not the file (a chat's attachment, a `.gz`'s payload),
    // so they are not saved over it.
    const editable = !readOnly && !bytes && Boolean(fileUuid);
    const { loaded, changed } = useTextFileSave({ fileUuid, editable, onDirtyStateChange, registerSaveHandler, label: 'the score' });
    const drawing = useScoreRender(text, shareToken);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        const load = async () => {
            setLoading(true);
            setLoadError(null);
            try {
                const source = bytes ?? new Uint8Array(await (await apiFetch(contentUrl, { signal })).arrayBuffer());
                if (signal.aborted) return;
                // A leading byte-order mark is dropped by the decoder.
                const body = new TextDecoder('utf-8').decode(source);
                setText(body);
                loaded(body);
            } catch (e) {
                if (signal.aborted) return;
                console.error('Failed to read the score:', e);
                setText(null);
                setLoadError(e instanceof Error ? e.message : String(e));
            } finally {
                if (!signal.aborted) setLoading(false);
            }
        };
        void load();
        return () => controller.abort();
    }, [bytes, loaded, contentUrl]);

    const handleChange = (value: string, meta?: TextChangeMeta) => {
        setText(value);
        changed(value, meta);
    };

    if (loading) return <StatusPane tone="loading">{t('preview.abcScore.loading')}</StatusPane>;

    if (loadError !== null || text === null) {
        return (
            <div className="status-pane status-pane--filled status-pane--stacked status-pane--padded status-pane--error">
                <AlertCircle size={36} />
                <strong>{t('preview.abcScore.loadFailed')}</strong>
                <span className={styles.errorDetail}>{loadError}</span>
            </div>
        );
    }

    const render: ScoreRender | null = drawing.render;
    const failure = failureText(drawing.failure, t);
    const problems = render?.problems ?? [];

    // Over the score and the player when there is nothing to draw or play.
    const nothingDrawn = (
        failure ?? (problems.length > 0
            ? (
                <span className={styles.noticeRow}>
                    <span>{t('preview.abcScore.invalid', { count: problems.length })}</span>
                    <button type="button" className={`ui-secondary-action ${styles.noticeAction}`} onClick={() => setTab('code')}>
                        {t('preview.abcScore.showProblems')}
                    </button>
                </span>
            )
            : null)
    );
    const notice = (content: React.ReactNode) => (
        <div className="vw-notice-bar" role="status">
            <AlertCircle size={14} />
            <span>{content}</span>
        </div>
    );

    const drawn = (body: (musicXml: string) => React.ReactNode) => {
        if (render?.musicxml) {
            return (
                <div className={styles.pane}>
                    {failure && notice(failure)}
                    <div className={styles.paneBody}>{body(render.musicxml)}</div>
                </div>
            );
        }
        if (nothingDrawn) return <div className={styles.pane}>{notice(nothingDrawn)}</div>;
        return <StatusPane tone="loading">{t('preview.abcScore.drawing')}</StatusPane>;
    };

    return (
        <ScoreTabs active={tab} onChange={setTab} info={render?.summary ? <SummaryLine summary={render.summary} /> : undefined}>
            {tab === 'score' && drawn((musicXml) => <ScoreView xmlContent={musicXml} />)}
            {tab === 'daw' && drawn((musicXml) => (
                <ScorePlayback musicXml={musicXml} filename={filename} fileUuid={fileUuid} shareToken={shareToken} />
            ))}
            {tab === 'code' && (
                <div className={styles.pane}>
                    {failure && notice(failure)}
                    <div className={styles.paneBody}>
                        <TextEditor
                            value={text}
                            onChange={handleChange}
                            filename={filename}
                            fileUuid={fileUuid}
                            readOnly={!editable}
                        />
                    </div>
                    {problems.length > 0 && (
                        <div className={styles.problems}>
                            <div className={styles.problemsTitle}>{t('preview.abcScore.problems', { count: problems.length })}</div>
                            <ul className={styles.problemList}>
                                {problems.map((problem, index) => (
                                    // The same problem may be reported twice at one place.
                                    <li key={`${problem.line}:${problem.voice}:${problem.bar}:${index}`} className={styles.problem}>
                                        <span className={styles.problemPlace}>{problemPlace(problem, t)}</span>
                                        <span className={styles.problemMessage}>{problem.message}</span>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}
                </div>
            )}
        </ScoreTabs>
    );
};

export default AbcScoreViewer;
