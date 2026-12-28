import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FileText, X, Captions, Pencil, Undo2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AiIndexReport, AiIndexUnit } from '../../Sidebar/aiIndexTypes';
import { buildTranscriptUrl } from './fileUrls';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';
import ConfirmDialog from '../../../common/ConfirmDialog';
import WordEditor from './wordCorrections/WordEditor';
import { transcriptEdit } from './wordCorrections/transcriptEdit';
import { useWordCorrections } from './wordCorrections/useWordCorrections';
import SubtitleLanguageMenu from './subtitleTranslation/SubtitleLanguageMenu';
import { translatedRows, type TranslatedCue } from './subtitleTranslation/translationCues';
import type { TranslationStatus } from './subtitleTranslation/useSubtitleTranslation';
import styles from './TranscriptPanel.module.css';

type TranscriptChunk = {
    /** Its place in the stored list. */
    index: number;
    text: string;
    start: number;
    end: number;
};

type TranscriptSegment = {
    id: string;
    text: string;
    start: number;
    end: number;
    chunks: TranscriptChunk[];
};

interface TranscriptPanelProps {
    /** Whether the scrollable transcript list is shown. */
    open: boolean;
    fileUuid: string;
    /** Kept for API compatibility; no longer rendered in the header. */
    filename?: string;
    currentTime: number;
    onSeek?: (seconds: number) => void;
    shareToken?: string;
    compact?: boolean;
    variant?: 'audio' | 'video';
    placement?: 'bottom' | 'right';
    onClose?: () => void;
    /** Where the caller places the panel: its fixed part as a class... */
    className?: string;
    /** ...and what it computes, inline. */
    style?: React.CSSProperties;
    /** Whether the current line is overlaid as a caption. Independent of `open`. */
    subtitles?: boolean;
    /** When provided, the list header shows a toggle for the caption overlay. */
    onSubtitlesChange?: (enabled: boolean) => void;
    /** Placement of the caption overlay, fixed and computed parts as for the panel. */
    subtitleClassName?: string;
    subtitleStyle?: React.CSSProperties;
    /**
     * The language the subtitles are translated into, `null` for the
     * original. The translation is drawn by `TranslatedCaption`, which the
     * player places; while one is set the original caption is not drawn.
     */
    translateLang?: string | null;
    /**
     * The translated units of the language chosen (the player asks for them:
     * the caption reads the same ones). While given, the list says the text
     * in that language; a line not translated yet is the original, dimmed.
     */
    translation?: { cues: readonly TranslatedCue[]; status: TranslationStatus };
    /** When provided (and not on a share), the header offers the language. */
    onTranslateLangChange?: (lang: string | null) => void;
    /** The transcript was corrected: whatever was made from its words is of the old ones. */
    onCorrected?: () => void;
}

const formatTime = (seconds: number) => {
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
    const total = Math.floor(seconds);
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    if (hours > 0) {
        return `${hours}:${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
    }
    return `${minutes}:${secs.toString().padStart(2, '0')}`;
};

const asText = (value: unknown): string => {
    if (value == null) return '';
    if (typeof value === 'string') return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    return '';
};

const asNumber = (value: unknown): number | null => {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim()) {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : null;
    }
    return null;
};

const normalizeChunk = (chunk: unknown, index: number): TranscriptChunk | null => {
    if (!chunk || typeof chunk !== 'object') return null;
    const record = chunk as Record<string, unknown>;
    const text = asText(record.text);
    if (!text) return null;

    let start = asNumber(record.start);
    let end = asNumber(record.end);
    const timestamp = record.timestamp;
    if ((start == null || end == null) && Array.isArray(timestamp) && timestamp.length >= 2) {
        start = asNumber(timestamp[0]);
        end = asNumber(timestamp[1]);
    }

    if (start == null || end == null) return null;
    if (end < start) {
        const tmp = start;
        start = end;
        end = tmp;
    }

    return {
        index,
        text,
        start,
        end,
    };
};

const extractTranscriptChunks = (unit: AiIndexUnit): TranscriptChunk[] => {
    const fields = [unit.custom_fields, unit.payload].filter((value): value is Record<string, unknown> => Boolean(value) && typeof value === 'object');
    for (const fieldSet of fields) {
        const raw = fieldSet.transcription_chunks;
        if (!Array.isArray(raw)) continue;
        const chunks = raw
            .map((item, index) => normalizeChunk(item, index))
            .filter((item): item is TranscriptChunk => Boolean(item));
        if (chunks.length > 0) return chunks;
    }
    return [];
};

const isTranscriptUnit = (unit: AiIndexUnit | null | undefined) => {
    const unitType = unit?.unit_type?.trim().toLowerCase() || '';
    return unitType === 'media_transcript' || unitType === 'transcript';
};

// The transcript API serves the timestamped chunks straight from the RDB
// (media_transcriptions) exactly once; the AI index summary no longer
// carries them, so there is no fallback URL. A file with no transcript is
// answered 200 with no units: that is an empty list, not a failure (only
// `apiFetch` throws, on a request that really failed).
const loadTranscriptReport = async (fileUuid: string, shareToken: string | undefined, signal: AbortSignal) => {
    const response = await apiFetch(buildTranscriptUrl(fileUuid, shareToken), {
        credentials: 'include',
        signal,
    });
    const report = (await response.json()) as AiIndexReport;
    return (report?.units || []).filter(isTranscriptUnit);
};

const sentenceEndPattern = /[。！？!?]$/;
const softBreakGapSeconds = 0.35;
const hardBreakGapSeconds = 1.0;
const minSegmentChars = 18;
const maxSegmentChars = 160;
const maxSegmentSeconds = 11;

const normalizeTranscriptText = (text: string) => text.replace(/\s+/g, ' ').trim();

const normalizeTranscriptLength = (text: string) => text.replace(/\s+/g, '').length;

const isElementVisibleWithinContainer = (
    element: HTMLElement | null,
    container: HTMLElement | null,
): boolean => {
    if (!element || !container) return false;
    const elementRect = element.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    if (containerRect.height <= 0) return false;
    return elementRect.bottom > containerRect.top && elementRect.top < containerRect.bottom;
};

const transcriptFollowTargetRatio = 1 / 3;
const transcriptEdgeSegmentWindow = 2;
const transcriptScrollTolerancePx = 8;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

const isTranscriptEdgeSegment = (index: number, total: number) => {
    if (total <= transcriptEdgeSegmentWindow * 2) return true;
    return index < transcriptEdgeSegmentWindow || index >= total - transcriptEdgeSegmentWindow;
};

const getTranscriptActiveIndex = (segments: readonly { start: number; end: number }[], currentTime: number) => {
    if (segments.length === 0) return -1;
    if (!Number.isFinite(currentTime)) return 0;

    // When there is a gap between chunks, keep the previous line active until
    // the midpoint between adjacent segments so scrubbing does not jump back
    // to the first line immediately.
    for (let index = 0; index < segments.length; index += 1) {
        const segment = segments[index];
        const nextSegment = segments[index + 1];
        if (!nextSegment) return index;

        const transitionPoint = (segment.end + nextSegment.start) / 2;
        if (currentTime <= transitionPoint) return index;
    }

    return segments.length - 1;
};

// Captions should disappear between lines instead of lingering until the next
// one starts, so use the real segment window with a small lead/tail tolerance.
const subtitleLeadSeconds = 0.15;
const subtitleTailSeconds = 0.6;

const getSubtitleActiveIndex = (segments: TranscriptSegment[], currentTime: number) => {
    if (segments.length === 0 || !Number.isFinite(currentTime)) return -1;
    for (let index = 0; index < segments.length; index += 1) {
        const segment = segments[index];
        if (currentTime < segment.start - subtitleLeadSeconds) return -1;
        const nextSegment = segments[index + 1];
        const tailLimit = nextSegment
            ? Math.min(segment.end + subtitleTailSeconds, nextSegment.start)
            : segment.end + subtitleTailSeconds;
        if (currentTime <= Math.max(tailLimit, segment.start)) return index;
    }
    return -1;
};

const scrollTranscriptSegmentToUpperThird = (container: HTMLElement, element: HTMLElement) => {
    const containerRect = container.getBoundingClientRect();
    const elementRect = element.getBoundingClientRect();
    const targetOffset = containerRect.height * transcriptFollowTargetRatio;
    const currentOffset = elementRect.top - containerRect.top;
    const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
    const nextScrollTop = clamp(container.scrollTop + currentOffset - targetOffset, 0, maxScrollTop);

    if (Math.abs(nextScrollTop - container.scrollTop) <= transcriptScrollTolerancePx) return;
    container.scrollTo({ top: nextScrollTop, behavior: 'auto' });
};

const splitTranscriptSentences = (text: string): string[] => {
    const cleaned = text.replace(/\r\n/g, '\n').trim();
    if (!cleaned) return [];

    const segments: string[] = [];
    let current = '';
    const pushCurrent = () => {
        const trimmed = current.trim();
        if (trimmed) segments.push(trimmed);
        current = '';
    };

    for (let index = 0; index < cleaned.length; index += 1) {
        const char = cleaned[index];
        current += char;
        if (char === '\n' || char === '。' || char === '！' || char === '？' || char === '!' || char === '?') {
            pushCurrent();
        }
    }

    pushCurrent();
    return segments;
};

const sentenceLengthHints = (text: string): number[] => splitTranscriptSentences(text)
    .map((sentence) => normalizeTranscriptLength(sentence))
    .filter((length) => length > 0);

const groupTranscriptChunks = (chunks: TranscriptChunk[], transcriptText = ''): TranscriptSegment[] => {
    const segments: TranscriptSegment[] = [];
    let current: TranscriptChunk[] = [];
    const lengthHints = sentenceLengthHints(transcriptText);
    let hintIndex = 0;
    let currentHintLength = lengthHints[hintIndex] ?? 0;

    const flush = () => {
        if (current.length === 0) return;
        const text = normalizeTranscriptText(current
            .map((chunk) => chunk.text)
            .join('')
        );
        if (!text) {
            current = [];
            return;
        }
        segments.push({
            id: `${segments.length}-${current[0]?.start ?? 0}`,
            text,
            start: current[0].start,
            end: current[current.length - 1].end,
            chunks: current,
        });
        current = [];
        if (hintIndex < lengthHints.length - 1) {
            hintIndex += 1;
            currentHintLength = lengthHints[hintIndex] ?? 0;
        }
    };

    for (let index = 0; index < chunks.length; index += 1) {
        const chunk = chunks[index];
        current.push(chunk);

        const next = chunks[index + 1];
        const currentText = normalizeTranscriptText(current
            .map((item) => item.text)
            .join('')
        );
        const currentEndsSentence = sentenceEndPattern.test(currentText);
        const gapToNext = next ? Math.max(0, next.start - chunk.end) : 0;
        const currentDuration = current[current.length - 1].end - current[0].start;
        const currentNormalizedLength = normalizeTranscriptLength(currentText);
        const targetReached = currentHintLength > 0 && currentNormalizedLength >= Math.max(12, Math.round(currentHintLength * 0.9));
        const hasEnoughContent = currentText.length >= minSegmentChars || currentDuration >= 1.0;
        const shouldBreak = !next
            || gapToNext >= hardBreakGapSeconds
            || (targetReached && (currentEndsSentence || gapToNext >= softBreakGapSeconds || currentDuration >= 1.2))
            || (currentEndsSentence && hasEnoughContent && gapToNext >= softBreakGapSeconds)
            || currentText.length >= maxSegmentChars
            || currentDuration >= maxSegmentSeconds;

        if (shouldBreak) {
            flush();
        }
    }

    flush();
    return segments;
};

/** The panel's own surface (TranscriptPanel.module.css says why it is chrome). */
const transcriptPanelClass = (
    variant: 'audio' | 'video' = 'audio',
    compact = false,
    placement: 'bottom' | 'right' = 'bottom',
): string => {
    if (placement === 'right') {
        return `${styles.panel} ${styles.panelDocked} ${variant === 'video' ? styles.panelDockedVideo : styles.panelDockedAudio} ${compact ? styles.panelDockedCompact : styles.panelDockedRegular}`;
    }
    if (variant === 'video') return `${styles.panel} ${styles.panelCard}`;
    return `${styles.panel} ${styles.panelSheet} ${compact ? styles.panelSheetCompact : styles.panelSheetRegular}`;
};

/** How tall the list may grow before it scrolls; docked to the side, the panel's own height decides. */
const segmentListClass = (variant: 'audio' | 'video', compact: boolean, placement: 'bottom' | 'right'): string => {
    if (placement === 'right') return styles.segmentListDocked;
    if (variant === 'video') return styles.segmentListVideo;
    return compact ? styles.segmentListCompact : styles.segmentListRegular;
};

const TranscriptPanel: React.FC<TranscriptPanelProps> = ({
    open,
    fileUuid,
    currentTime,
    onSeek,
    shareToken,
    compact = false,
    variant = 'audio',
    placement = 'bottom',
    onClose,
    className,
    style,
    subtitles = false,
    onSubtitlesChange,
    subtitleClassName,
    subtitleStyle,
    translateLang = null,
    translation,
    onTranslateLangChange,
    onCorrected,
}) => {
    const { t } = useTranslation();
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [segments, setSegments] = useState<TranscriptSegment[]>([]);
    // How many times the words were changed from here: each reads them again.
    const [revision, setRevision] = useState(0);
    const corrections = useWordCorrections(fileUuid, open && !shareToken && segments.length > 0);
    const [correcting, setCorrecting] = useState(false);
    const [editingId, setEditingId] = useState<string | null>(null);
    const [askingToDrop, setAskingToDrop] = useState(false);
    const [changeFailed, setChangeFailed] = useState(false);
    const transcriptScrollRef = useRef<HTMLDivElement | null>(null);
    const activeSegmentRef = useRef<HTMLButtonElement | null>(null);
    const previousActiveIndexRef = useRef<number>(-1);
    const loadedKeyRef = useRef<string>('');

    const cacheKey = useMemo(() => `${shareToken || 'private'}:${fileUuid}`, [fileUuid, shareToken]);

    useEffect(() => {
        loadedKeyRef.current = '';
        previousActiveIndexRef.current = -1;
        setLoading(false);
        setError(null);
        setSegments([]);
        setCorrecting(false);
        setEditingId(null);
        setChangeFailed(false);
    }, [cacheKey]);

    useEffect(() => {
        if (!open) {
            previousActiveIndexRef.current = -1;
        }
    }, [open]);

    const needsTranscript = open || subtitles;

    useEffect(() => {
        if (!needsTranscript || !fileUuid) return;
        const wanted = `${cacheKey}#${revision}`;
        if (loadedKeyRef.current === wanted) return;
        // The words after a correction take the place of the ones shown; the
        // list and where it is scrolled to stay until then.
        const again = loadedKeyRef.current.startsWith(`${cacheKey}#`);

        const controller = new AbortController();
        const { signal } = controller;
        if (!again) setLoading(true);
        setError(null);

        (async () => {
            try {
                const transcriptUnits = await loadTranscriptReport(fileUuid, shareToken, signal);
                const primaryUnit = transcriptUnits[0] || null;
                const allChunks = transcriptUnits.flatMap((unit) => extractTranscriptChunks(unit));
                const orderedChunks = [...allChunks].sort((a, b) => a.start - b.start || a.end - b.end);
                const nextSegments = groupTranscriptChunks(orderedChunks, asText(primaryUnit?.source_text));

                if (!signal.aborted) {
                    setSegments(nextSegments);
                    // An empty answer is not kept: the transcription may
                    // still be running, so opening the panel again asks again.
                    if (transcriptUnits.length > 0 || again) loadedKeyRef.current = wanted;
                }
            } catch (fetchError) {
                if (signal.aborted) return;
                setError(t('preview.transcriptUnavailable'));
                console.error('Failed to load transcript:', fetchError);
            } finally {
                if (!signal.aborted) {
                    setLoading(false);
                }
            }
        })();

        return () => controller.abort();
    }, [cacheKey, fileUuid, needsTranscript, revision, shareToken, t]);

    // The list: the original lines, or the sentences of the translation where
    // there is one (`translatedRows`), each line with what it says in the original.
    const rows = useMemo(
        () => (translation ? translatedRows(segments, translation.cues) : segments.map((segment) => ({ id: segment.id, start: segment.start, end: segment.end, text: segment.text, source: segment.text, pending: false }))),
        [segments, translation],
    );

    useEffect(() => {
        if (!open || rows.length === 0) return;
        const activeElement = activeSegmentRef.current;
        const scrollContainer = transcriptScrollRef.current;
        if (!activeElement || !scrollContainer) return;

        const resolvedIndex = getTranscriptActiveIndex(rows, currentTime);
        if (resolvedIndex < 0) return;
        if (previousActiveIndexRef.current === resolvedIndex) return;
        previousActiveIndexRef.current = resolvedIndex;

        const isVisible = isElementVisibleWithinContainer(activeElement, scrollContainer);
        if (!isVisible) return;

        if (isTranscriptEdgeSegment(resolvedIndex, rows.length)) {
            if (Math.abs(activeElement.getBoundingClientRect().top - scrollContainer.getBoundingClientRect().top) > transcriptScrollTolerancePx) {
                activeElement.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            }
            return;
        }

        scrollTranscriptSegmentToUpperThird(scrollContainer, activeElement);
    }, [currentTime, open, rows]);

    const activeIndex = useMemo(() => {
        return getTranscriptActiveIndex(rows, currentTime);
    }, [currentTime, rows]);

    const subtitleSegment = useMemo(() => {
        if (!subtitles || translateLang) return null;
        const index = getSubtitleActiveIndex(segments, currentTime);
        return index >= 0 ? segments[index] : null;
    }, [currentTime, subtitles, segments, translateLang]);

    // A translated list is of sentences, not of the transcript's lines.
    const correctable = corrections.editable && !translation && !shareToken && segments.length > 0;
    const editing = correctable && correcting;

    const wordsChanged = () => {
        setEditingId(null);
        setRevision((count) => count + 1);
        onCorrected?.();
    };

    const saveLine = async (segment: TranscriptSegment, text: string) => {
        const edit = transcriptEdit(segment.chunks, text);
        if (edit) await corrections.correct(edit);
        wordsChanged();
    };

    /** Drops the correction, or takes the outdated one up. */
    const changeAll = async (change: () => Promise<void>) => {
        setChangeFailed(false);
        try {
            await change();
            wordsChanged();
        } catch (failure) {
            console.error('Failed to change the corrections of a transcript:', failure);
            setChangeFailed(true);
        }
    };

    if (!open && !subtitles) return null;

    const subtitleOverlay = subtitleSegment
        ? (
            <div
                aria-live="polite"
                className={subtitleClassName ? `${styles.subtitleOverlay} ${subtitleClassName}` : styles.subtitleOverlay}
                style={subtitleStyle}
            >
                {/* Drawn over the video frame, so it takes the `--on-media-*`
                    family rather than `.vw-plate` itself: a caption has to wrap
                    and the plate is `white-space: nowrap`. The text shadow is
                    `--on-media-scrim` for the same reason the scrim exists --
                    light glyphs have to survive whatever the next frame is. */}
                <div className={`${styles.subtitleCaption} ${compact ? styles.subtitleCaptionCompact : styles.subtitleCaptionRegular}`}>
                    {subtitleSegment.text}
                </div>
            </div>
        )
        : null;

    if (!open) return subtitleOverlay;

    return (
        <>
        {subtitleOverlay}
        <div className={className ? `${transcriptPanelClass(variant, compact, placement)} ${className}` : transcriptPanelClass(variant, compact, placement)} style={style}>
            <div className={styles.header}>
                <div className={styles.title}>
                    <FileText size={14} />
                    <span>{t('preview.transcript')}</span>
                </div>
                <div className={styles.headerActions}>
                    {/* The language takes its place: the panel is 380px, and the title is to stay on one line. */}
                    {!(onTranslateLangChange && !shareToken) && (
                        <div className={styles.lineCount}>
                            {t('preview.transcriptLineCount', { count: segments.length })}
                        </div>
                    )}
                    {onTranslateLangChange && !shareToken && (
                        <SubtitleLanguageMenu lang={translateLang} onChange={onTranslateLangChange} />
                    )}
                    {correctable && (
                        <button
                            type="button"
                            onClick={() => {
                                setCorrecting(!correcting);
                                setEditingId(null);
                            }}
                            aria-pressed={correcting}
                            aria-label={correcting ? t('preview.words.finish') : t('preview.words.correctTranscript')}
                            title={correcting ? t('preview.words.finish') : t('preview.words.correctTranscript')}
                            className={`ui-icon-button ui-icon-button--round ${correcting ? styles.subtitleToggleOn : ''}`}
                        >
                            <Pencil size={14} />
                        </button>
                    )}
                    {onSubtitlesChange && (
                        <button
                            type="button"
                            onClick={() => onSubtitlesChange(!subtitles)}
                            aria-pressed={subtitles}
                            aria-label={subtitles ? t('preview.transcriptSubtitleHide') : t('preview.transcriptSubtitleShow')}
                            title={subtitles ? t('preview.transcriptSubtitleHide') : t('preview.transcriptSubtitleShow')}
                            className={`ui-icon-button ui-icon-button--round ${subtitles ? styles.subtitleToggleOn : ''}`}
                            // Only the "on" branch is written, so while the
                            // toggle is off React sets nothing and the class
                            // keeps its own hover; an unconditional fill here
                            // would outrank it and leave the button inert.
                        >
                            <Captions size={15} />
                        </button>
                    )}
                    {onClose && (
                        <button
                            type="button"
                            onClick={onClose}
                            aria-label={t('common.close')}
                            title={t('common.close')}
                            className="ui-icon-button ui-icon-button--round"
                        >
                            <X size={14} />
                        </button>
                    )}
                </div>
            </div>

            {(editing || (corrections.editable && corrections.reusable)) && (
                <div className={styles.correctionNotice}>
                    <span role="status">
                        {changeFailed
                            ? t('preview.words.failed')
                            : t(corrections.reusable ? 'preview.words.outdatedReusable' : (corrections.state === 'in_use' ? 'preview.words.inUse' : 'preview.words.pickLine'))}
                    </span>
                    {corrections.reusable && (
                        <button type="button" className={`ui-secondary-action ${styles.correctionAction}`} onClick={() => void changeAll(corrections.reuse)}>
                            {t('preview.words.reuse')}
                        </button>
                    )}
                    {editing && corrections.state === 'in_use' && (
                        <button type="button" className={`ui-secondary-action ${styles.correctionAction}`} onClick={() => setAskingToDrop(true)}>
                            {t('preview.words.drop')}
                        </button>
                    )}
                </div>
            )}

            <div className={`${styles.segmentList} ${segmentListClass(variant, compact, placement)}`} ref={transcriptScrollRef}>
                {loading && (
                    // `filled={false}`: the panel already paints its own
                    // ground, and the pane's --viewer-canvas would cover it.
                    <StatusPane tone="loading" filled={false}>
                        {t('preview.transcriptLoading')}
                    </StatusPane>
                )}

                {!loading && error && (
                    <div className={`status-pane ${styles.notice}`}>
                        {error}
                    </div>
                )}

                {!loading && !error && segments.length === 0 && (
                    <div className={`status-pane ${styles.notice}`}>
                        {t('preview.transcriptEmpty')}
                    </div>
                )}

                {!loading && !error && (translation?.status === 'failed' || translation?.status === 'no-model') && (
                    <div className={styles.translateNotice} role="status">{t(translation.status === 'no-model' ? 'preview.subtitleTranslateNoModel' : 'preview.subtitleTranslateFailed')}</div>
                )}

                {!loading && !error && rows.map((segment, index) => {
                    const isActive = index === activeIndex;
                    const line = editing && segment.id === editingId ? segments.find((candidate) => candidate.id === segment.id) : undefined;
                    if (line) {
                        return (
                            <div key={segment.id} className={`${styles.segmentRow} ${styles.segmentRowEditing}`}>
                                <div className={`${styles.segmentTime} ${styles.segmentTimeActive}`}>{formatTime(segment.start)}</div>
                                <WordEditor
                                    text={line.text}
                                    label={t('preview.words.lineLabel', { time: formatTime(segment.start) })}
                                    onSave={(text) => saveLine(line, text)}
                                    onCancel={() => setEditingId(null)}
                                />
                            </div>
                        );
                    }
                    return (
                        <button
                            key={segment.id}
                            ref={isActive ? activeSegmentRef : undefined}
                            type="button"
                            // While correcting, a press opens the line; it
                            // is heard from its start as well.
                            onClick={() => {
                                onSeek?.(Math.max(0, segment.start));
                                if (editing) setEditingId(segment.id);
                            }}
                            disabled={!onSeek && !editing}
                            // The line being spoken is a state-driven resting
                            // fill, which is what `.ui-state-row` is for: the
                            // background goes in as `--row-base` so the class
                            // keeps the hover the inline fill used to swallow.
                            // `is-inert` covers the no-seek case, where a
                            // hover would promise something that cannot happen.
                            className={`ui-state-row${onSeek ? '' : ' is-inert'} ${styles.segmentRow} ${isActive ? styles.segmentRowActive : styles.segmentRowInactive} ${onSeek ? styles.segmentRowSeekable : styles.segmentRowInert}`}
                            title={onSeek ? `${formatTime(segment.start)} - ${formatTime(segment.end)}${segment.text !== segment.source ? `\n${segment.source}` : ''}` : (segment.text !== segment.source ? segment.source : '')}
                        >
                            <div className={`${styles.segmentTime} ${isActive ? styles.segmentTimeActive : styles.segmentTimeInactive}`}>
                                {formatTime(segment.start)}
                            </div>
                            <div className={`${styles.segmentText} ${isActive ? styles.segmentTextActive : styles.segmentTextInactive}${segment.pending && translation ? ` ${styles.segmentTextPending}` : ''}`}>
                                {segment.text}
                            </div>
                        </button>
                    );
                })}
            </div>
        </div>
        <ConfirmDialog
            isOpen={askingToDrop}
            onClose={() => setAskingToDrop(false)}
            onConfirm={async () => {
                await changeAll(corrections.drop);
                setAskingToDrop(false);
            }}
            icon={<Undo2 size={24} />}
            title={t('preview.words.dropTitle')}
            message={t('preview.words.dropTranscript')}
        />
        </>
    );
};

export default TranscriptPanel;
