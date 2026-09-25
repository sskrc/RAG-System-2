import React from 'react';

// EmulatorJS runs in its own page (public/emulator.html). The overlay opens it
// for a ROM, and GbDispatchPreview opens it for a `.gb` that turned out to be a
// Game Boy ROM rather than a GenBank file — one definition so the two cannot
// drift apart.

interface EmulatorFrameProps {
    romUrl: string;
    system: string | null | undefined;
}

export const EmulatorFrame: React.FC<EmulatorFrameProps> = ({ romUrl, system }) => (
    <div style={{ width: '100%', height: '100%', background: 'var(--media-ground)' }}>
        <iframe
            src={`/emulator.html?rom=${encodeURIComponent(romUrl)}&system=${encodeURIComponent(system || '')}`}
            style={{ width: '100%', height: '100%', border: 'none' }}
            sandbox="allow-scripts allow-same-origin allow-pointer-lock allow-downloads"
            allow="autoplay; gamepad; fullscreen"
        />
    </div>
);
