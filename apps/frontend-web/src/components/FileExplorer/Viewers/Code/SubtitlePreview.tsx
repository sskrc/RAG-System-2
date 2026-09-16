import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Captions } from 'lucide-react';
import { formatMediaTime } from '../../../../utils/fileUtils';
import StatusPane from '../../../common/StatusPane';

interface SubtitlePreviewProps {
    value: string;
    filename: string;
}

interface Cue {
    start: number | null; // seconds
    end: number | null;
    speaker: string | null;
    text: string;
}

const timecodeToSeconds = (raw: string): number | null => {
    // Supports "HH:MM:SS,mmm", "HH:MM:SS.mmm", "MM:SS.mmm", "H:MM:SS.cc" (ASS)
    const match = raw.trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})$/);
    if (!match) return null;
    const [, h, m, s, frac] = match;
    const millis = Number((frac + '000').slice(0, 3));
    return (Number(h || 0) * 3600) + (Number(m) * 60) + Number(s) + millis / 1000;
};

const stripHtmlTags = (text: string) => text.replace(/<[^>]+>/g, '');

const parseSrtOrVtt = (source: string): Cue[] => {
    const cues: Cue[] = [];
    const blocks = source.replace(/\r/g, '').split(/\n{2,}/);
    for (const block of blocks) {
        const lines = block.split('\n').filter(l => l.trim() !== '');
        if (lines.length === 0) continue;
        const timingIndex = lines.findIndex(l => l.includes('-->'));
        if (timingIndex === -1) continue;
        const [startRaw, endRaw] = lines[timingIndex].split('-->');
        const start = timecodeToSeconds(startRaw.trim().split(' ')[0]);
        const end = timecodeToSeconds((endRaw || '').trim().split(' ')[0]);
        const text = stripHtmlTags(lines.slice(timingIndex + 1).join('\n')).trim();
        if (text) cues.push({ start, end, speaker: null, text });
    }
    return cues;
};

const parseAss = (source: string): Cue[] => {
    const cues: Cue[] = [];
    const lines = source.replace(/\r/g, '').split('\n');
    let format: string[] | null = null;
    let inEvents = false;

    for (const line of lines) {
        const trimmed = line.trim();
        if (/^\[events\]$/i.test(trimmed)) { inEvents = true; continue; }
        if (/^\[.+\]$/.test(trimmed)) { inEvents = false; continue; }
        if (!inEvents) continue;

        if (/^format\s*:/i.test(trimmed)) {
            format = trimmed.split(':')[1].split(',').map(f => f.trim().toLowerCase());
            continue;
        }
        if (!/^dialogue\s*:/i.test(trimmed)) continue;

        const fields = format || ['layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text'];
        const payload = trimmed.slice(trimmed.indexOf(':') + 1);
        const parts = payload.split(',');
        const record: Record<string, string> = {};
        fields.forEach((field, i) => {
            record[field] = field === 'text' ? parts.slice(i).join(',') : (parts[i] || '');
        });

        const text = (record.text || '')
            .replace(/\{[^}]*\}/g, '') // ASS style override tags
            .replace(/\\N/gi, '\n')
            .replace(/\\h/g, ' ')
            .trim();
        if (!text) continue;
        cues.push({
            start: timecodeToSeconds(record.start || ''),
            end: timecodeToSeconds(record.end || ''),
            speaker: (record.name || '').trim() || null,
            text,
        });
    }
    return cues;
};

const parseLrc = (source: string): Cue[] => {
    const cues: Cue[] = [];
    const lines = source.replace(/\r/g, '').split('\n');
    for (const line of lines) {
        const tagMatches = [...line.matchAll(/\[(\d{1,2}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g)];
        if (tagMatches.length === 0) continue;
        const text = line.replace(/\[[^\]]*\]/g, '').trim();
        if (!text) continue;
        for (const match of tagMatches) {
            const [, m, s, frac] = match;
            const millis = frac ? Number((frac + '00').slice(0, 3)) : 0;
            cues.push({ start: Number(m) * 60 + Number(s) + millis / 1000, end: null, speaker: null, text });
        }
    }
    return cues.sort((a, b) => (a.start ?? 0) - (b.start ?? 0));
};

const parseSubtitles = (filename: string, source: string): Cue[] => {
    const ext = filename.split('.').pop()?.toLowerCase() || '';
    if (ext === 'lrc') return parseLrc(source);
    if (ext === 'ass' || ext === 'ssa') return parseAss(source);
    return parseSrtOrVtt(source);
};

const SubtitlePreview: React.FC<SubtitlePreviewProps> = ({ value, filename }) => {
    const { t } = useTranslation();
    const cues = useMemo(() => {
        try {
            return parseSubtitles(filename, value);
        } catch {
            return [];
        }
    }, [filename, value]);

    const totalDuration = useMemo(() => {
        let max = 0;
        cues.forEach(cue => {
            if (cue.end != null) max = Math.max(max, cue.end);
            else if (cue.start != null) max = Math.max(max, cue.start);
        });
        return max;
    }, [cues]);

    if (cues.length === 0) {
        return (
            <StatusPane tone="info" stacked padded icon={<AlertCircle size={28} />}>{t('preview.subtitle.noCues', '字幕キューが見つかりませんでした')}</StatusPane>
        );
    }

    return (
        // The cue list is chrome, not paper: the file carries no styling of its
        // own that survives parsing (ASS override tags are stripped above), so
        // the whole pane follows the theme off the ordinary viewer tokens.
        //
        // This stays a plain block rather than becoming `.vw-shell` + `.vw-scroll`:
        // the shell is a flex column, and the reading column below centres itself
        // with `margin: 0 auto`, which in a flex container stops it stretching and
        // leaves it hugging its text instead of filling the 820px measure.
        <div style={{ height: '100%', overflowY: 'auto', background: 'var(--viewer-canvas)', color: 'var(--text-primary)' }}>
            <div style={{ maxWidth: '820px', margin: '0 auto', padding: 'var(--space-7)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', marginBottom: 'var(--space-6)' }}>
                    <Captions size={18} />
                    <span style={{ fontWeight: 'var(--weight-semibold)' }}>{t('preview.subtitle.title', '字幕 / 歌詞')}</span>
                    <span style={{ color: 'var(--text-muted)', fontSize: 'var(--text-3)' }}>
                        {t('preview.subtitle.stats', '{{count}} キュー / {{duration}}', {
                            count: cues.length,
                            duration: formatMediaTime(totalDuration),
                        })}
                    </span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                    {cues.map((cue, index) => (
                        <div
                            key={index}
                            style={{
                                display: 'flex', gap: 'var(--space-6)', padding: 'var(--space-4) var(--space-5)', borderRadius: 'var(--radius-2)',
                                background: index % 2 === 0 ? 'var(--row-stripe)' : 'transparent',
                            }}
                        >
                            <div style={{ flexShrink: 0, width: '110px', color: 'var(--accent-primary)', fontFamily: 'var(--font-mono)', fontSize: 'var(--text-2)', paddingTop: 'var(--space-1)' }}>
                                {cue.start != null ? formatMediaTime(cue.start) : '--'}
                                {cue.end != null && <span style={{ color: 'var(--text-muted)' }}> → {formatMediaTime(cue.end)}</span>}
                            </div>
                            <div style={{ whiteSpace: 'pre-wrap', fontSize: 'var(--text-3)', lineHeight: 'var(--leading-normal)' }}>
                                {/* The amber this used to be was our own highlight, not the
                                    cue's: an ASS speaker name carries no color once the style
                                    override tags are stripped. So it becomes the app's second
                                    accent, which keeps it distinct from the timecode's. */}
                                {cue.speaker && <span style={{ color: 'var(--accent-secondary)', fontWeight: 'var(--weight-semibold)', marginRight: 'var(--space-4)' }}>{cue.speaker}:</span>}
                                {cue.text}
                            </div>
                        </div>
                    ))}
                </div>
            </div>
        </div>
    );
};

export default SubtitlePreview;
