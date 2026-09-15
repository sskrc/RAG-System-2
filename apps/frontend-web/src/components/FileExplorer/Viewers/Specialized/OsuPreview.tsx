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
            <div style={{ padding: 'var(--space-7) var(--space-8)', borderBottom: '1px solid #333', display: 'flex', gap: 'var(--space-7)', alignItems: 'center', background: '#1a1a1a' }}>
                {modeInfo.icon}
                <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 'var(--text-5)', fontWeight: 'var(--weight-bold)' }}>{metadata.Title || t('preview.osu.unknownBeatmap')}</div>
                    <div style={{ fontSize: 'var(--text-3)', opacity: 0.6, display: 'flex', alignItems: 'center', gap: 'var(--space-4)', marginTop: 'var(--space-2)' }}>
                        <User size={14} /> {metadata.Artist} | {t('preview.osu.creator')}: {metadata.Creator}
                    </div>
                </div>
                <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-semibold)', color: '#facc15' }}>{metadata.Version || t('preview.osu.standard')}</div>
                    <div style={{ fontSize: 'var(--text-2)', opacity: 0.5 }}>{t('preview.osu.mode')}: {modeInfo.name}</div>
                </div>
            </div>

            <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>
                {/* Stats Sidebar */}
                <div style={{ width: '240px', borderRight: '1px solid #222', padding: 'var(--space-8)', background: '#0d0d0d' }}>
                    <div style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-bold)', color: '#555', marginBottom: 'var(--space-6)', textTransform: 'uppercase' }}>{t('preview.osu.difficultyStats')}</div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
                        {[
                            { label: t('preview.osu.circleSize'), val: metadata.CircleSize },
                            { label: t('preview.osu.overallDifficulty'), val: metadata.OverallDifficulty },
                            { label: t('preview.osu.approachRate'), val: metadata.ApproachRate },
                        ].map((stat, i) => (
                            <div key={i} style={{ background: '#1a1a1a', padding: 'var(--space-4) var(--space-5)', borderRadius: 'var(--radius-2)', borderLeft: '3px solid #ec4899' }}>
                                <div style={{ fontSize: 'var(--text-1)', opacity: 0.4, marginBottom: 'var(--space-1)' }}>{stat.label}</div>
                                <div style={{ fontWeight: 'var(--weight-semibold)', fontSize: 'var(--text-3)' }}>{stat.val || '0'}</div>
                            </div>
                        ))}
                    </div>

                    <div style={{ marginTop: 'auto', padding: 'var(--space-6)', background: '#ffffff05', borderRadius: 'var(--radius-3)', fontSize: 'var(--text-2)', color: '#888', display: 'flex', gap: 'var(--space-4)' }}>
                        <Info size={16} style={{ color: '#ec4899', flexShrink: 0 }} />
                        {t('preview.osu.description', { mode: metadata.Mode })}
                    </div>
                </div>

                {/* Objects View */}
                <div style={{ flex: 1, padding: 'var(--space-8)', overflowY: 'auto', background: '#050505' }}>
                    <div style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-bold)', color: '#555', marginBottom: 'var(--space-6)', textTransform: 'uppercase' }}>{t('preview.osu.hitObjects', { count: hitObjects.length })}</div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                        {hitObjects.slice(0, 500).map((obj, i) => (
                            <div key={i} style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 'var(--space-6)',
                                padding: 'var(--space-4) var(--space-6)',
                                background: '#111',
                                borderRadius: 'var(--radius-1)',
                                fontSize: 'var(--text-2)',
                                borderLeft: `2px solid ${obj.type & 1 ? '#ec4899' : obj.type & 2 ? '#3b82f6' : '#6b7280'}`
                            }}>
                                <span style={{ width: '60px', opacity: 0.5 }}>{obj.time}ms</span>
                                <span style={{ fontWeight: 'var(--weight-semibold)' }}>{obj.type & 1 ? 'HitCircle' : obj.type & 2 ? 'Slider' : obj.type & 12 ? 'Spinner' : 'Object'}</span>
                                <span style={{ opacity: 0.3 }}>({obj.x}, {obj.y})</span>
                            </div>
                        ))}
                        {hitObjects.length > 500 && (
                            <div style={{ textAlign: 'center', padding: 'var(--space-4)', opacity: 0.3, fontSize: 'var(--text-2)' }}>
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
