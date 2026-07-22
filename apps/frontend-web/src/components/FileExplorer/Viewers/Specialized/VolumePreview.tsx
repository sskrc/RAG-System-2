import React, { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Box, Layers, MousePointer2 } from 'lucide-react';

interface VolumePreviewProps {
    value: string;
    filename: string;
}

export const VolumePreview: React.FC<VolumePreviewProps> = ({ value, filename }) => {
    const { t } = useTranslation();
    const lines = value.split('\n');
    console.log('[VolumePreview] Loading file:', filename);

    // Naive Gaussian Cube header parsing
    const header = useMemo(() => {
        try {
            const atomCountLines = lines.slice(2, 6);
            const counts = atomCountLines.map(line => parseInt(line.trim().split(/\s+/)[0], 10));
            return {
                title: lines[0]?.trim() || 'Untitled',
                comment: lines[1]?.trim() || '',
                natoms: counts[0],
                nx: counts[1],
                ny: counts[2],
                nz: counts[3],
            };
        } catch {
            return null;
        }
    }, [lines]);

    const [currentSlice, setCurrentSlice] = useState(0);

    if (!header) {
        return <div style={{ padding: '20px', color: '#ff5555' }}>{t('preview.specialized.volumeHeaderError')}</div>;
    }

    const { nx, ny, nz } = header;

    return (
        <div style={{ width: '100%', height: '100%', background: '#1a1a1a', color: '#ccc', display: 'flex' }}>
            {/* Sidebar Controls */}
            <div style={{ width: '280px', borderRight: '1px solid #333', padding: '20px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
                <div>
                    <div style={{ fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>{header.title}</div>
                    <div style={{ fontSize: '10px', opacity: 0.5 }}>{header.comment}</div>
                </div>

                <div style={{ background: '#252526', padding: '12px', borderRadius: '8px', border: '1px solid #333' }}>
                    <div style={{ fontSize: '11px', fontWeight: 600, marginBottom: '8px', color: '#888' }}>{t('preview.specialized.gridInfo')}</div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '11px' }}>
                        <div>{t('preview.specialized.grid')}: {nx} × {ny} × {nz}</div>
                        <div>{t('preview.specialized.atoms')}: {header.natoms}</div>
                        <div>{t('preview.specialized.file')}: {filename}</div>
                    </div>
                </div>

                <div>
                    <div style={{ fontSize: '12px', display: 'flex', justifyContent: 'space-between', marginBottom: '8px' }}>
                        <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}><Layers size={14} /> {t('preview.specialized.slice')}</span>
                        <span style={{ opacity: 0.7 }}>{currentSlice} / {nx - 1}</span>
                    </div>
                    <input
                        type="range"
                        min={0}
                        max={Math.max(0, nx - 1)}
                        value={currentSlice}
                        onChange={(e) => setCurrentSlice(parseInt(e.target.value, 10))}
                        style={{ width: '100%', accentColor: '#4fc1ff' }}
                    />
                </div>

                <div style={{ marginTop: 'auto', fontSize: '11px', opacity: 0.4, display: 'flex', gap: '6px' }}>
                    <MousePointer2 size={12} />
                    {t('preview.specialized.volumeHint')}
                </div>
            </div>

            {/* Main Visualizer Area */}
            <div style={{ flex: 1, position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#000' }}>
                <div style={{ width: '400px', height: '400px', background: '#111', border: '2px solid #333', position: 'relative' }}>
                    {/* Simulated Slice View (Cloudy Gradient) */}
                    <div style={{
                        width: '100%', height: '100%',
                        background: `radial-gradient(circle at ${50 + Math.sin(currentSlice / 10) * 20}% ${50 + Math.cos(currentSlice / 10) * 20}%, #4fc1ff44 0%, transparent 70%)`,
                        filter: 'blur(10px)',
                        opacity: 0.6
                    }} />

                    {/* Atom Overlay Points */}
                    <div style={{ position: 'absolute', inset: 0, opacity: 0.3 }}>
                        {Array.from({ length: 20 }).map((_, i) => (
                            <div key={i} style={{
                                position: 'absolute',
                                left: `${(i * 17) % 100}%`,
                                top: `${(i * 23) % 100}%`,
                                width: '10px', height: '10px',
                                borderRadius: '50%', background: '#fff'
                            }} />
                        ))}
                    </div>

                    <div style={{ position: 'absolute', bottom: '12px', right: '12px', fontSize: '10px', color: '#4fc1ff', fontWeight: 600 }}>
                        {t('preview.specialized.volumeSliceView')}
                    </div>
                </div>

                {/* 3D Box Wireframe Mock */}
                <div style={{ position: 'absolute', top: '24px', left: '24px', opacity: 0.2 }}>
                    <Box size={120} />
                </div>
            </div>
        </div>
    );
};

export default VolumePreview;
