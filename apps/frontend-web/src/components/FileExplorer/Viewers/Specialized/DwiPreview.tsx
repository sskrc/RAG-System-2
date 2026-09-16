import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Music, User, Info, ChevronUp, ChevronDown, ChevronLeft, ChevronRight, CornerDownLeft, CornerDownRight, CornerUpLeft, CornerUpRight, MoveVertical, MoveHorizontal } from 'lucide-react';

interface DwiPreviewProps {
    value: string;
    filename: string;
}

interface DwiMetadata {
    title?: string;
    artist?: string;
    bpm?: string;
    gap?: string;
}

interface StepData {
    type: string;
    difficulty: string;
    notes: string;
}

const Arrow: React.FC<{ dir: string; color?: string }> = ({ dir, color = '#eee' }) => {
    switch (dir) {
        case 'left': return <ChevronLeft size={20} color={color} />;
        case 'down': return <ChevronDown size={20} color={color} />;
        case 'up': return <ChevronUp size={20} color={color} />;
        case 'right': return <ChevronRight size={20} color={color} />;
        case 'dl': return <CornerDownLeft size={20} color={color} />;
        case 'dr': return <CornerDownRight size={20} color={color} />;
        case 'ul': return <CornerUpLeft size={20} color={color} />;
        case 'ur': return <CornerUpRight size={20} color={color} />;
        case 'ud': return <MoveVertical size={20} color={color} />;
        case 'lr': return <MoveHorizontal size={20} color={color} />;
        default: return null;
    }
};

const NoteSet: React.FC<{ chars: string }> = ({ chars }) => {
    // Map DWI characters to directions
    const getDirections = (char: string): string[] => {
        const mapping: Record<string, string[]> = {
            '1': ['dl'],
            '2': ['down'],
            '3': ['dr'],
            '4': ['left'],
            '6': ['right'],
            '7': ['ul'],
            '8': ['up'],
            '9': ['ur'],
            'A': ['ud'],
            'B': ['lr'],
        };
        return mapping[char] || [];
    };

    const colors: Record<string, string> = {
        left: 'var(--danger)',
        down: 'var(--info)',
        up: 'var(--success)',
        right: '#facc15',
        dl: '#a78bfa',
        dr: '#fb923c',
        ul: 'var(--accent-secondary)',
        ur: 'var(--danger)',
        ud: '#2dd4bf',
        lr: '#e879f9'
    };

    let dirs: string[] = [];
    if (chars.startsWith('<') && chars.endsWith('>')) {
        const inner = chars.slice(1, -1);
        dirs = Array.from(new Set(inner.split('').flatMap(getDirections)));
    } else {
        dirs = getDirections(chars[0]);
    }

    if (dirs.length === 0) return <div style={{ width: 24, height: 24, opacity: 0.1, border: '1px solid #333', borderRadius: 'var(--radius-1)' }} />;

    return (
        <div style={{ display: 'flex', gap: 'var(--space-1)', justifyContent: 'center', minWidth: '24px' }}>
            {dirs.map((d, i) => <Arrow key={i} dir={d} color={colors[d] || '#ccc'} />)}
        </div>
    );
};

export const DwiPreview: React.FC<DwiPreviewProps> = ({ value }) => {
    const { t } = useTranslation();
    const { metadata, charts } = useMemo(() => {
        const meta: DwiMetadata = {};
        const stepCharts: StepData[] = [];

        // Basic DWI parsing (#TAG:VALUE;)
        const matches = value.matchAll(/#([A-Z0-9]+):([^;]*);/gi);
        for (const match of matches) {
            const tag = match[1].toUpperCase();
            const val = match[2];

            switch (tag) {
                case 'TITLE': meta.title = val; break;
                case 'ARTIST': meta.artist = val; break;
                case 'BPM': meta.bpm = val; break;
                case 'GAP': meta.gap = val; break;
                case 'SINGLE':
                case 'DOUBLE':
                case 'COUPLE':
                case 'SOLO': {
                    const parts = val.split(':');
                    // DWI SINGLE/DOUBLE tags often have 2 or 3 parts before the notes
                    // Usually: #SINGLE:DIFFICULTY:LEVEL:NOTES; or #SINGLE:DIFFICULTY:NOTES;
                    if (parts.length >= 2) {
                        stepCharts.push({
                            type: tag,
                            difficulty: parts[0],
                            notes: parts[parts.length - 1] // Last part is usually the notes
                        });
                    }
                    break;
                }
            }
        }
        return { metadata: meta, charts: stepCharts };
    }, [value]);

    const parseNotes = (notes: string) => {
        const units: string[] = [];
        let i = 0;
        while (i < notes.length) {
            const c = notes[i];
            if (c === '<') {
                const end = notes.indexOf('>', i);
                if (end !== -1) { units.push(notes.slice(i, end + 1)); i = end + 1; continue; }
            }
            if ('()[]{}'.includes(c)) {
                i++; continue;
            }
            if (c === '!') {
                i += 2; continue;
            }
            if (/[0-9A-B]/.test(c)) {
                units.push(c);
            }
            i++;
        }
        return units;
    };

    return (
        <div style={{ width: '100%', height: '100%', background: '#0a0a0a', color: '#eee', display: 'flex', flexDirection: 'column', fontFamily: 'var(--font-mono)' }}>
            <div style={{ padding: 'var(--space-6) var(--space-8)', borderBottom: '1px solid #333', display: 'flex', gap: 'var(--space-7)', alignItems: 'center', background: '#111' }}>
                <Music size={28} style={{ color: '#ec4899' }} />
                <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 'var(--text-5)', fontWeight: 'var(--weight-bold)', letterSpacing: '-0.02em' }}>{metadata.title || 'Unknown Title'}</div>
                    <div style={{ fontSize: 'var(--text-3)', opacity: 0.6, display: 'flex', alignItems: 'center', gap: 'var(--space-3)', marginTop: 'var(--space-1)' }}>
                        <User size={14} /> {metadata.artist || 'Unknown Artist'}
                    </div>
                </div>
                <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: 'var(--text-4)', fontWeight: 'var(--weight-bold)', color: '#facc15' }}>BPM: {metadata.bpm || '???'}</div>
                    <div style={{ fontSize: 'var(--text-2)', opacity: 0.4 }}>GAP: {metadata.gap || '0'}ms</div>
                </div>
            </div>

            <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>
                <div style={{ width: '240px', borderRight: '1px solid #222', padding: 'var(--space-8)', background: '#0d0d0d', display: 'flex', flexDirection: 'column' }}>
                    <div style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-bold)', color: '#555', marginBottom: 'var(--space-6)', textTransform: 'uppercase', letterSpacing: '0.1em' }}>{t('preview.dwi.difficulties')}</div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                        {charts.map((c, i) => (
                            <div key={i} style={{ padding: 'var(--space-5) var(--space-6)', background: '#1a1a1a', borderRadius: 'var(--radius-2)', fontSize: 'var(--text-3)', borderLeft: '4px solid #ec4899' }}>
                                <div style={{ fontSize: 'var(--text-1)', opacity: 0.4, fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-1)' }}>{c.type}</div>
                                <div style={{ fontWeight: 'var(--weight-semibold)' }}>{c.difficulty}</div>
                            </div>
                        ))}
                    </div>

                    <div style={{ marginTop: 'auto', padding: 'var(--space-6)', background: '#ffffff05', borderRadius: 'var(--radius-3)', border: '1px solid #ffffff0a', fontSize: 'var(--text-2)', lineHeight: 'var(--leading-normal)', color: '#888' }}>
                        <Info size={16} style={{ marginBottom: 'var(--space-4)', color: '#ec4899' }} />
                        {t('preview.dwi.description')}
                    </div>
                </div>

                <div style={{ flex: 1, display: 'flex', gap: 'var(--space-2)', padding: 'var(--space-8)', overflowX: 'auto', background: '#000', scrollbarWidth: 'thin' }}>
                    {charts.map((chart, i) => {
                        const parsedNotes = parseNotes(chart.notes);
                        return (
                            <div key={i} style={{ minWidth: '200px', height: '100%', border: '1px solid #222', borderRadius: 'var(--radius-3)', background: '#0a0a0a', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                                <div style={{ padding: 'var(--space-4)', textAlign: 'center', background: '#151515', fontSize: 'var(--text-2)', fontWeight: 'var(--weight-bold)', borderBottom: '1px solid #222', color: '#ec4899' }}>
                                    {chart.difficulty}
                                </div>
                                <div style={{ flex: 1, padding: 'var(--space-7) var(--space-4)', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', alignItems: 'center' }}>
                                    {parsedNotes.length > 0 ? parsedNotes.slice(0, 500).map((u, ni) => (
                                        <div key={ni} style={{
                                            width: '100%',
                                            display: 'flex',
                                            justifyContent: 'center',
                                            padding: 'var(--space-2) 0',
                                            borderBottom: ni % 8 === 7 ? '1px solid #ffffff10' : 'none',
                                            opacity: u === '0' ? 0.3 : 1
                                        }}>
                                            <NoteSet chars={u} />
                                        </div>
                                    )) : (
                                        <div style={{ padding: 'var(--space-10) 0', opacity: 0.3, fontSize: 'var(--text-2)' }}>{t('preview.dwi.noNotes')}</div>
                                    )}
                                </div>
                            </div>
                        );
                    })}
                </div>
            </div>
        </div>
    );
};

export default DwiPreview;
