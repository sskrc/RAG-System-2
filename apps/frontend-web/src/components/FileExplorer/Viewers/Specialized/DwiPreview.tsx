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
        left: '#f87171',
        down: '#60a5fa',
        up: '#34d399',
        right: '#facc15',
        dl: '#a78bfa',
        dr: '#fb923c',
        ul: '#c084fc',
        ur: '#f87171',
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

    if (dirs.length === 0) return <div style={{ width: 24, height: 24, opacity: 0.1, border: '1px solid #333', borderRadius: '4px' }} />;

    return (
        <div style={{ display: 'flex', gap: '2px', justifyContent: 'center', minWidth: '24px' }}>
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
            <div style={{ padding: '16px 24px', borderBottom: '1px solid #333', display: 'flex', gap: '20px', alignItems: 'center', background: '#111' }}>
                <Music size={28} className="text-pink-500" />
                <div style={{ flex: 1 }}>
                    <div style={{ fontSize: '20px', fontWeight: 700, letterSpacing: '-0.02em' }}>{metadata.title || 'Unknown Title'}</div>
                    <div style={{ fontSize: '13px', opacity: 0.6, display: 'flex', alignItems: 'center', gap: '6px', marginTop: '2px' }}>
                        <User size={14} /> {metadata.artist || 'Unknown Artist'}
                    </div>
                </div>
                <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: '16px', fontWeight: 800, color: '#facc15' }}>BPM: {metadata.bpm || '???'}</div>
                    <div style={{ fontSize: '11px', opacity: 0.4 }}>GAP: {metadata.gap || '0'}ms</div>
                </div>
            </div>

            <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>
                <div style={{ width: '240px', borderRight: '1px solid #222', padding: '24px', background: '#0d0d0d', display: 'flex', flexDirection: 'column' }}>
                    <div style={{ fontSize: '11px', fontWeight: 700, color: '#555', marginBottom: '16px', textTransform: 'uppercase', letterSpacing: '0.1em' }}>{t('preview.dwi.difficulties')}</div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                        {charts.map((c, i) => (
                            <div key={i} style={{ padding: '12px 16px', background: '#1a1a1a', borderRadius: '8px', fontSize: '13px', borderLeft: '4px solid #ec4899', transition: 'transform 0.2s' }} className="hover:scale-105 cursor-pointer">
                                <div style={{ fontSize: '10px', opacity: 0.4, fontWeight: 600, marginBottom: '2px' }}>{c.type}</div>
                                <div style={{ fontWeight: 600 }}>{c.difficulty}</div>
                            </div>
                        ))}
                    </div>

                    <div style={{ marginTop: 'auto', padding: '16px', background: '#ffffff05', borderRadius: '12px', border: '1px solid #ffffff0a', fontSize: '11px', lineHeight: '1.5', color: '#888' }}>
                        <Info size={16} style={{ marginBottom: '8px', color: '#ec4899' }} />
                        {t('preview.dwi.description')}
                    </div>
                </div>

                <div style={{ flex: 1, display: 'flex', gap: '4px', padding: '24px', overflowX: 'auto', background: '#000', scrollbarWidth: 'thin' }}>
                    {charts.map((chart, i) => {
                        const parsedNotes = parseNotes(chart.notes);
                        return (
                            <div key={i} style={{ minWidth: '200px', height: '100%', border: '1px solid #222', borderRadius: '12px', background: '#0a0a0a', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                                <div style={{ padding: '10px', textAlign: 'center', background: '#151515', fontSize: '12px', fontWeight: 700, borderBottom: '1px solid #222', color: '#ec4899' }}>
                                    {chart.difficulty}
                                </div>
                                <div style={{ flex: 1, padding: '20px 10px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '6px', alignItems: 'center' }}>
                                    {parsedNotes.length > 0 ? parsedNotes.slice(0, 500).map((u, ni) => (
                                        <div key={ni} style={{
                                            width: '100%',
                                            display: 'flex',
                                            justifyContent: 'center',
                                            padding: '4px 0',
                                            borderBottom: ni % 8 === 7 ? '1px solid #ffffff10' : 'none',
                                            opacity: u === '0' ? 0.3 : 1
                                        }}>
                                            <NoteSet chars={u} />
                                        </div>
                                    )) : (
                                        <div style={{ padding: '40px 0', opacity: 0.3, fontSize: '12px' }}>{t('preview.dwi.noNotes')}</div>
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
