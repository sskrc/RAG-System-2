import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FileText, X, Captions } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AiIndexReport, AiIndexUnit } from '../../Sidebar/aiIndexTypes';
import { buildTranscriptUrl } from './fileUrls';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';

type TranscriptChunk = {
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
    style?: React.CSSProperties;
    /** Whether the current line is overlaid as a caption. Independent of `open`. */
    subtitles?: boolean;
    /** When provided, the list header shows a toggle for the caption overlay. */
    onSubtitlesChange?: (enabled: boolean) => void;
    /** Positioning for the caption overlay (bottom/zIndex etc.). */
    subtitleStyle?: React.CSSProperties;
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

const normalizeChunk = (chunk: unknown): TranscriptChunk | null => {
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
            .map((item) => normalizeChunk(item))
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
// carries them, so there is no fallback URL.
const loadTranscriptReport = async (fileUuid: string, shareToken?: string) => {
    const response = await apiFetch(buildTranscriptUrl(fileUuid, shareToken), {
        credentials: 'include',
    });
    const report = (await response.json()) as AiIndexReport;
    const transcriptUnits = (report?.units || []).filter(isTranscriptUnit);
    if (transcriptUnits.length === 0) {
        throw new Error(`HTTP ${response.status}`);
    }

    return transcriptUnits;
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

const getTranscriptActiveIndex = (segments: TranscriptSegment[], currentTime: number) => {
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

/**
 * The panel's own surface.
 *
 * A transcript is text the application is showing about the file, not part of
 * the file's pixels, so this is chrome and follows the theme even in the video
 * variant where the panel is parked over the frame. Only the caption overlay
 * further down is genuinely on-media, and that one takes `--on-media-*`.
 *
 * The three grounds were hand-mixed near-blacks; each maps onto the token the
 * app already has for that job -- `--panel-bg` for a blurred surface with
 * content behind it, and the `--sheet-top`/`--sheet-bottom` pair for the
 * gradient the audio player docks.
 */
const transcriptPanelBaseStyle = (
    variant: 'audio' | 'video' = 'audio',
    compact = false,
    placement: 'bottom' | 'right' = 'bottom',
): React.CSSProperties => {
    if (placement === 'right') {
        return {
            padding: compact ? 'var(--space-4) var(--space-5) var(--space-5)' : 'var(--space-5)',
            borderLeft: '1px solid var(--border-color)',
            background: variant === 'video' ? 'var(--panel-bg)' : 'linear-gradient(180deg, var(--sheet-top), var(--sheet-bottom))',
            backdropFilter: 'blur(12px)',
            boxShadow: 'var(--shadow-lg)',
            display: 'flex',
            flexDirection: 'column',
            gap: 'var(--space-4)',
            color: 'var(--text-primary)',
            minHeight: 0,
            // Callers position this panel with explicit top/bottom offsets.
            // A fixed height would override `bottom` and push the panel past
            // the container's lower edge, so leave the height to the box.
            borderTopLeftRadius: 'var(--radius-4)',
            borderBottomLeftRadius: 'var(--radius-4)',
            borderTopRightRadius: 0,
            borderBottomRightRadius: 0,
            overflow: 'hidden',
        };
    }

    if (variant === 'video') {
        return {
            marginTop: 'var(--space-5)',
            padding: 'var(--space-5)',
            borderRadius: 'var(--radius-4)',
            border: '1px solid var(--border-color)',
            background: 'var(--panel-bg)',
            backdropFilter: 'blur(12px)',
            boxShadow: 'var(--shadow-lg)',
            display: 'flex',
            flexDirection: 'column',
            gap: 'var(--space-4)',
            color: 'var(--text-primary)',
            minHeight: 0,
        };
    }

    return {
        padding: compact ? 'var(--space-4) var(--space-5) var(--space-5)' : 'var(--space-5) var(--space-6) var(--space-6)',
        borderTop: '1px solid var(--border-color)',
        background: 'linear-gradient(180deg, var(--sheet-top), var(--sheet-bottom))',
        display: 'flex',
        flexDirection: 'column',
        gap: 'var(--space-4)',
        color: 'var(--text-primary)',
        minHeight: 0,
    };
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
    style,
    subtitles = false,
    onSubtitlesChange,
    subtitleStyle,
}) => {
    const { t } = useTranslation();
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [segments, setSegments] = useState<TranscriptSegment[]>([]);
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
    }, [cacheKey]);

    useEffect(() => {
        if (!open) {
            previousActiveIndexRef.current = -1;
        }
    }, [open]);

    const needsTranscript = open || subtitles;

    useEffect(() => {
        if (!needsTranscript || !fileUuid) return;
        if (loadedKeyRef.current === cacheKey) return;

        let cancelled = false;
        setLoading(true);
        setError(null);

        (async () => {
            try {
                const transcriptUnits = await loadTranscriptReport(fileUuid, shareToken);
                const primaryUnit = transcriptUnits[0] || null;
                const allChunks = transcriptUnits.flatMap((unit) => extractTranscriptChunks(unit));
                const orderedChunks = [...allChunks].sort((a, b) => a.start - b.start || a.end - b.end);
                const nextSegments = groupTranscriptChunks(orderedChunks, asText(primaryUnit?.source_text));

                if (!cancelled) {
                    setSegments(nextSegments);
                    loadedKeyRef.current = cacheKey;
                }
            } catch (fetchError) {
                if (!cancelled) {
                    setError(t('preview.transcriptUnavailable', 'Transcript is unavailable for this file.'));
                }
                console.error('Failed to load transcript:', fetchError);
            } finally {
                if (!cancelled) {
                    setLoading(false);
                }
            }
        })();

        return () => {
            cancelled = true;
        };
    }, [cacheKey, fileUuid, needsTranscript, shareToken, t]);

    useEffect(() => {
        if (!open || segments.length === 0) return;
        const activeElement = activeSegmentRef.current;
        const scrollContainer = transcriptScrollRef.current;
        if (!activeElement || !scrollContainer) return;

        const resolvedIndex = getTranscriptActiveIndex(segments, currentTime);
        if (resolvedIndex < 0) return;
        if (previousActiveIndexRef.current === resolvedIndex) return;
        previousActiveIndexRef.current = resolvedIndex;

        const isVisible = isElementVisibleWithinContainer(activeElement, scrollContainer);
        if (!isVisible) return;

        if (isTranscriptEdgeSegment(resolvedIndex, segments.length)) {
            if (Math.abs(activeElement.getBoundingClientRect().top - scrollContainer.getBoundingClientRect().top) > transcriptScrollTolerancePx) {
                activeElement.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            }
            return;
        }

        scrollTranscriptSegmentToUpperThird(scrollContainer, activeElement);
    }, [currentTime, open, segments]);

    const activeIndex = useMemo(() => {
        return getTranscriptActiveIndex(segments, currentTime);
    }, [currentTime, segments]);

    const subtitleSegment = useMemo(() => {
        if (!subtitles) return null;
        const index = getSubtitleActiveIndex(segments, currentTime);
        return index >= 0 ? segments[index] : null;
    }, [currentTime, subtitles, segments]);

    if (!open && !subtitles) return null;

    const subtitleOverlay = subtitleSegment
        ? (
            <div
                aria-live="polite"
                style={{
                    position: 'absolute',
                    left: 0,
                    right: 0,
                    display: 'flex',
                    justifyContent: 'center',
                    padding: '0 var(--space-6)',
                    pointerEvents: 'none',
                    ...subtitleStyle,
                }}
            >
                {/* Drawn over the video frame, so it takes the `--on-media-*`
                    family rather than `.vw-plate` itself: a caption has to wrap
                    and the plate is `white-space: nowrap`. The text shadow is
                    `--on-media-scrim` for the same reason the scrim exists --
                    light glyphs have to survive whatever the next frame is. */}
                <div style={{
                    maxWidth: 'min(760px, 100%)',
                    padding: compact ? 'var(--space-3) var(--space-5)' : 'var(--space-4) var(--space-6)',
                    borderRadius: 'var(--radius-2)',
                    background: 'var(--on-media-plate)',
                    color: 'var(--on-media-text)',
                    fontSize: compact ? 'var(--text-3)' : 'var(--text-4)',
                    fontWeight: 'var(--weight-semibold)',
                    lineHeight: 'var(--leading-normal)',
                    textAlign: 'center',
                    textShadow: '0 1px 2px var(--on-media-scrim)',
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                }}>
                    {subtitleSegment.text}
                </div>
            </div>
        )
        : null;

    if (!open) return subtitleOverlay;

    const panelStyle = transcriptPanelBaseStyle(variant, compact, placement);
    /**
     * "Transcript unavailable" and "no transcript" are the same quiet card
     * inside the list. `.status-pane` owns the centring and the muted ink;
     * `height: auto` is here because the class fills its container, and a
     * one-line notice stretched down a 600px docked panel reads as a bug.
     */
    const noticeStyle: React.CSSProperties = {
        minHeight: '88px',
        height: 'auto',
        padding: 'var(--space-5)',
        borderRadius: 'var(--radius-3)',
        background: 'var(--surface-color)',
        border: '1px solid var(--border-color)',
        fontSize: 'var(--text-2)',
        lineHeight: 'var(--leading-normal)',
        textAlign: 'center',
    };

    return (
        <>
        {subtitleOverlay}
        <div style={{ ...panelStyle, ...style }}>
            <div style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 'var(--space-5)',
            }}>
                <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 'var(--space-4)',
                    minWidth: 0,
                    color: 'var(--text-primary)',
                    fontSize: 'var(--text-3)',
                    fontWeight: 'var(--weight-bold)',
                }}>
                    <FileText size={14} />
                    <span>{t('preview.transcript', 'Transcript')}</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', flexShrink: 0 }}>
                    <div style={{
                        padding: 'var(--space-2) var(--space-4)',
                        borderRadius: 'var(--radius-pill)',
                        background: 'var(--surface-color)',
                        border: '1px solid var(--border-color)',
                        color: 'var(--text-muted)',
                        fontSize: 'var(--text-1)',
                        fontWeight: 'var(--weight-bold)',
                        whiteSpace: 'nowrap',
                        flexShrink: 0,
                    }}>
                        {t('preview.transcriptLineCount', '{{count}} lines', { count: segments.length })}
                    </div>
                    {onSubtitlesChange && (
                        <button
                            type="button"
                            onClick={() => onSubtitlesChange(!subtitles)}
                            aria-pressed={subtitles}
                            aria-label={subtitles ? t('preview.transcriptSubtitleHide', 'Hide subtitles') : t('preview.transcriptSubtitleShow', 'Show subtitles')}
                            title={subtitles ? t('preview.transcriptSubtitleHide', 'Hide subtitles') : t('preview.transcriptSubtitleShow', 'Show subtitles')}
                            className="ui-icon-button ui-icon-button--round"
                            // Only the "on" branch is written, so while the
                            // toggle is off React sets nothing and the class
                            // keeps its own hover; an unconditional fill here
                            // would outrank it and leave the button inert.
                            style={{
                                color: subtitles ? 'var(--accent-primary)' : undefined,
                                borderColor: subtitles ? 'var(--accent-border)' : undefined,
                                background: subtitles ? 'var(--accent-soft)' : undefined,
                            }}
                        >
                            <Captions size={15} />
                        </button>
                    )}
                    {onClose && (
                        <button
                            type="button"
                            onClick={onClose}
                            aria-label={t('common.close', 'Close')}
                            title={t('common.close', 'Close')}
                            className="ui-icon-button ui-icon-button--round"
                        >
                            <X size={14} />
                        </button>
                    )}
                </div>
            </div>

            <div style={{
                flex: 1,
                minHeight: 0,
                maxHeight: placement === 'right' ? 'none' : (variant === 'video' ? '40vh' : (compact ? '160px' : '220px')),
                overflowY: 'auto',
                display: 'flex',
                flexDirection: 'column',
                gap: 'var(--space-4)',
                paddingRight: 'var(--space-1)',
            }} ref={transcriptScrollRef}>
                {loading && (
                    // `filled={false}`: the panel already paints its own
                    // ground, and the pane's --viewer-canvas would cover it.
                    <StatusPane tone="loading" filled={false}>
                        {t('preview.transcriptLoading', 'Loading transcript...')}
                    </StatusPane>
                )}

                {!loading && error && (
                    <div className="status-pane" style={noticeStyle}>
                        {error}
                    </div>
                )}

                {!loading && !error && segments.length === 0 && (
                    <div className="status-pane" style={noticeStyle}>
                        {t('preview.transcriptEmpty', 'No transcript available.')}
                    </div>
                )}

                {!loading && !error && segments.map((segment, index) => {
                    const isActive = index === activeIndex;
                    return (
                        <button
                            key={segment.id}
                            ref={isActive ? activeSegmentRef : undefined}
                            type="button"
                            onClick={() => {
                                if (!onSeek) return;
                                onSeek(Math.max(0, segment.start));
                            }}
                            disabled={!onSeek}
                            // The line being spoken is a state-driven resting
                            // fill, which is what `.ui-state-row` is for: the
                            // background goes in as `--row-base` so the class
                            // keeps the hover the inline fill used to swallow.
                            // `is-inert` covers the no-seek case, where a
                            // hover would promise something that cannot happen.
                            className={`ui-state-row${onSeek ? '' : ' is-inert'}`}
                            style={{
                                appearance: 'none',
                                '--row-base': isActive ? 'var(--accent-soft)' : 'var(--surface-color)',
                                border: '1px solid',
                                borderColor: isActive ? 'var(--accent-border)' : 'var(--border-color)',
                                color: 'inherit',
                                borderRadius: 'var(--radius-3)',
                                padding: 'var(--space-4) var(--space-5)',
                                textAlign: 'left',
                                cursor: onSeek ? 'pointer' : 'default',
                                display: 'flex',
                                alignItems: 'flex-start',
                                gap: 'var(--space-5)',
                                minWidth: 0,
                            }}
                            title={onSeek ? `${formatTime(segment.start)} - ${formatTime(segment.end)}` : ''}
                        >
                            <div style={{
                                minWidth: '54px',
                                padding: 'var(--space-2) var(--space-4)',
                                borderRadius: 'var(--radius-pill)',
                                // Stronger than the row's own `--accent-soft`
                                // so the timestamp stays legible as a chip on
                                // top of it; `--accent-on-soft` is the label
                                // color that tint was measured against.
                                background: isActive ? 'var(--accent-border)' : 'var(--surface-hover)',
                                border: '1px solid var(--border-color)',
                                color: isActive ? 'var(--accent-on-soft)' : 'var(--text-muted)',
                                fontSize: 'var(--text-2)',
                                fontWeight: 'var(--weight-bold)',
                                textAlign: 'center',
                                flexShrink: 0,
                            }}>
                                {formatTime(segment.start)}
                            </div>
                            <div style={{
                                minWidth: 0,
                                color: 'var(--text-primary)',
                                fontSize: 'var(--text-2)',
                                lineHeight: 'var(--leading-loose)',
                                whiteSpace: 'pre-wrap',
                                wordBreak: 'break-word',
                                opacity: isActive ? 1 : 0.92,
                            }}>
                                {segment.text}
                            </div>
                        </button>
                    );
                })}
            </div>
        </div>
        </>
    );
};

export default TranscriptPanel;
