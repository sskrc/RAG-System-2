import React, { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Box, Layers, MousePointer2 } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';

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
        return <StatusPane tone="error">{t('preview.specialized.volumeHeaderError')}</StatusPane>;
    }

    const { nx, ny, nz } = header;

    return (
        <div className="vw-shell vw-shell--row">
            {/* Sidebar Controls. Chrome, so it follows the theme; the flex
                column is kept inline because `.vw-panel--stack` is the pinned
                header / scrolling body / footer form, which this is not - here
                the column exists only so the gesture hint can sit on
                `margin-top: auto`. */}
            <div
                className="vw-panel vw-panel--left vw-scroll"
                style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}
            >
                <div>
                    <div style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-2)' }}>{header.title}</div>
                    {/* `--text-muted` rather than the opacity this had: fading
                        dark ink on a light panel costs far more legibility than
                        fading light ink on a dark one. */}
                    <div style={{ fontSize: 'var(--text-1)', color: 'var(--text-muted)' }}>{header.comment}</div>
                </div>

                <div className="vw-card">
                    <div className="vw-card-label">{t('preview.specialized.gridInfo')}</div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', fontSize: 'var(--text-2)' }}>
                        <div>{t('preview.specialized.grid')}: {nx} × {ny} × {nz}</div>
                        <div>{t('preview.specialized.atoms')}: {header.natoms}</div>
                        <div>{t('preview.specialized.file')}: {filename}</div>
                    </div>
                </div>

                <div>
                    <div className="vw-section" style={{ justifyContent: 'space-between' }}>
                        <span style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}><Layers size={14} /> {t('preview.specialized.slice')}</span>
                        <span>{currentSlice} / {nx - 1}</span>
                    </div>
                    {/* The slider is a control in the app's chrome, so it takes
                        the app accent. It shared a literal with the transfer
                        function below, which is a coincidence of hue and not a
                        relationship: one is a widget, the other is the data. */}
                    <input
                        type="range"
                        min={0}
                        max={Math.max(0, nx - 1)}
                        value={currentSlice}
                        onChange={(e) => setCurrentSlice(parseInt(e.target.value, 10))}
                        style={{ width: '100%', accentColor: 'var(--accent-primary)' }}
                    />
                </div>

                <div style={{ marginTop: 'auto', fontSize: 'var(--text-2)', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                    <MousePointer2 size={12} />
                    {t('preview.specialized.volumeHint')}
                </div>
            </div>

            {/* Main Visualizer Area */}
            <div className="vw-stage">
                {/* The render box. What is inside it is a picture of the volume,
                    so its floor is the stage's own neutral ground rather than a
                    theme surface, and the 2px frame is what separates it from
                    the stage behind. The hand-written pair was #111 on #000 -
                    a lift of about six percent that the frame was already
                    carrying on its own. */}
                <div style={{ width: '400px', height: '400px', background: 'var(--media-ground)', border: '2px solid var(--on-media-border)', position: 'relative' }}>
                    {/* Simulated Slice View (Cloudy Gradient). The cyan wash is
                        the transfer function this preview stands in for: it is
                        drawing data, so it stays a literal and does not move
                        when the app's palette does. */}
                    <div style={{
                        width: '100%', height: '100%',
                        background: `radial-gradient(circle at ${50 + Math.sin(currentSlice / 10) * 20}% ${50 + Math.cos(currentSlice / 10) * 20}%, #4fc1ff44 0%, transparent 70%)`,
                        filter: 'blur(10px)',
                        opacity: 0.6
                    }} />

                    {/* Atom Overlay Points. White is the atoms' own mark in the
                        render, the way a molecule viewer's element colors are -
                        drawing data, left alone. */}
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

                    {/* The viewer naming its own view, drawn ON the render, so
                        it takes `--on-media-accent`: `--accent-primary` inverts
                        to a dark indigo in light, which this near-black box
                        would swallow. */}
                    <div style={{ position: 'absolute', bottom: '12px', right: '12px', fontSize: 'var(--text-1)', color: 'var(--on-media-accent)', fontWeight: 'var(--weight-semibold)' }}>
                        {t('preview.specialized.volumeSliceView')}
                    </div>
                </div>

                {/* 3D Box Wireframe Mock. It sits on the stage, not in the
                    chrome, so its ink is `--on-media-text`; inheriting
                    `--text-primary` from `.vw-shell` would paint it near-black
                    on a near-black ground once the app is in the light theme. */}
                <div style={{ position: 'absolute', top: '24px', left: '24px', opacity: 0.2, color: 'var(--on-media-text)' }}>
                    <Box size={120} />
                </div>
            </div>
        </div>
    );
};

export default VolumePreview;
