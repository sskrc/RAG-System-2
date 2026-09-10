import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { User, Info, Target, Drum, Apple, Layers } from 'lucide-react';

interface OsuPreviewProps {
    value: string;
    filename: string;
}

interface OsuMetadata {
    Title?: string;
    Artist?: string;
    Creator?: string;
    Version?: string;
    Mode?: string;
    CircleSize?: string;
    OverallDifficulty?: string;
    ApproachRate?: string;
}

interface HitObject {
    x: number;
    y: number;
    time: number;
    type: number;
}

export const OsuPreview: React.FC<OsuPreviewProps> = ({ value }) => {
    const { t } = useTranslation();
    const { metadata, hitObjects } = useMemo(() => {
        const meta: OsuMetadata = {};
        const objects: HitObject[] = [];
        let section = '';

        const lines = value.split('\n');
        lines.forEach(line => {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('//')) return;

            if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
                section = trimmed.slice(1, -1);
                return;
            }

            if (section === 'General' || section === 'Metadata' || section === 'Difficulty') {
                const parts = trimmed.split(':');
                if (parts.length >= 2) {
                    const key = parts[0].trim() as keyof OsuMetadata;
                    const val = parts.slice(1).join(':').trim();
                    (meta as any)[key] = val;
                }
            } else if (section === 'HitObjects') {
                const parts = trimmed.split(',');
                if (parts.length >= 3) {
                    objects.push({
                        x: parseInt(parts[0]),
                        y: parseInt(parts[1]),
                        time: parseInt(parts[2]),
                        type: parseInt(parts[3]),
                    });
                }
            }
        });

        return { metadata: meta, hitObjects: objects };
    }, [value]);

    const modeInfo = useMemo(() => {
        const mode = parseInt(metadata.Mode || '0');
        switch (mode) {
            case 1: return { name: 'Taiko', icon: <Drum size={24} style={{ color: '#ef4444' }} /> };
            case 2: return { name: 'Catch', icon: <Apple size={24} style={{ color: '#22c55e' }} /> };
            case 3: return { name: 'Mania', icon: <Layers size={24} style={{ color: '#a855f7' }} /> };
            default: return { name: 'osu!', icon: <Target size={24} style={{ color: '#ec4899' }} /> };
        }
    }, [metadata.Mode]);

    return (
        <div style={{ width: '100%', height: '100%', background: '#121212', color: '#eee', display: 'flex', flexDirection: 'column', fontFamily: 'var(--font-mono)' }}>
            <div style={{ padding: '20px 24px', borderBottom: '1px solid #333', display: 'flex', gap: '20px', alignItems: 'center', background: '#1a1a1a' }}>
                {modeInfo.icon}
                <div style={{ flex: 1 }}>
                    <div style={{ fontSize: '20px', fontWeight: 700 }}>{metadata.Title || t('preview.osu.unknownBeatmap')}</div>
                    <div style={{ fontSize: '13px', opacity: 0.6, display: 'flex', alignItems: 'center', gap: '8px', marginTop: '4px' }}>
                        <User size={14} /> {metadata.Artist} | {t('preview.osu.creator')}: {metadata.Creator}
                    </div>
                </div>
                <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: '14px', fontWeight: 600, color: '#facc15' }}>{metadata.Version || t('preview.osu.standard')}</div>
                    <div style={{ fontSize: '12px', opacity: 0.5 }}>{t('preview.osu.mode')}: {modeInfo.name}</div>
                </div>
            </div>

            <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>
                {/* Stats Sidebar */}
                <div style={{ width: '240px', borderRight: '1px solid #222', padding: '24px', background: '#0d0d0d' }}>
                    <div style={{ fontSize: '11px', fontWeight: 700, color: '#555', marginBottom: '16px', textTransform: 'uppercase' }}>{t('preview.osu.difficultyStats')}</div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                        {[
                            { label: t('preview.osu.circleSize'), val: metadata.CircleSize },
                            { label: t('preview.osu.overallDifficulty'), val: metadata.OverallDifficulty },
                            { label: t('preview.osu.approachRate'), val: metadata.ApproachRate },
                        ].map((stat, i) => (
                            <div key={i} style={{ background: '#1a1a1a', padding: '10px 14px', borderRadius: '8px', borderLeft: '3px solid #ec4899' }}>
                                <div style={{ fontSize: '10px', opacity: 0.4, marginBottom: '2px' }}>{stat.label}</div>
                                <div style={{ fontWeight: 600, fontSize: '14px' }}>{stat.val || '0'}</div>
                            </div>
                        ))}
                    </div>

                    <div style={{ marginTop: 'auto', padding: '16px', background: '#ffffff05', borderRadius: '12px', fontSize: '11px', color: '#888', display: 'flex', gap: '10px' }}>
                        <Info size={16} style={{ color: '#ec4899', flexShrink: 0 }} />
                        {t('preview.osu.description', { mode: metadata.Mode })}
                    </div>
                </div>

                {/* Objects View */}
                <div style={{ flex: 1, padding: '24px', overflowY: 'auto', background: '#050505' }}>
                    <div style={{ fontSize: '11px', fontWeight: 700, color: '#555', marginBottom: '16px', textTransform: 'uppercase' }}>{t('preview.osu.hitObjects', { count: hitObjects.length })}</div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                        {hitObjects.slice(0, 500).map((obj, i) => (
                            <div key={i} style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '16px',
                                padding: '8px 16px',
                                background: '#111',
                                borderRadius: '4px',
                                fontSize: '12px',
                                borderLeft: `2px solid ${obj.type & 1 ? '#ec4899' : obj.type & 2 ? '#3b82f6' : '#6b7280'}`
                            }}>
                                <span style={{ width: '60px', opacity: 0.5 }}>{obj.time}ms</span>
                                <span style={{ fontWeight: 600 }}>{obj.type & 1 ? 'HitCircle' : obj.type & 2 ? 'Slider' : obj.type & 12 ? 'Spinner' : 'Object'}</span>
                                <span style={{ opacity: 0.3 }}>({obj.x}, {obj.y})</span>
                            </div>
                        ))}
                        {hitObjects.length > 500 && (
                            <div style={{ textAlign: 'center', padding: '10px', opacity: 0.3, fontSize: '11px' }}>
                                {t('preview.osu.moreObjects', { count: hitObjects.length - 500 })}
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
};

export default OsuPreview;
