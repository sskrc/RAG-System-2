import React from 'react';
import styles from './EmulatorFrame.module.css';

// EmulatorJS runs in its own page (public/emulator.html). The overlay opens it
// for a ROM: a `.gb` whose head is not a GenBank file comes here too, since the
// sequence viewer's sniff turns it down.

interface EmulatorFrameProps {
    romUrl: string;
    system: string | null | undefined;
}

export const EmulatorFrame: React.FC<EmulatorFrameProps> = ({ romUrl, system }) => (
    <div className={styles.frameHost}>
        <iframe
            src={`/emulator.html?rom=${encodeURIComponent(romUrl)}&system=${encodeURIComponent(system || '')}`}
            className={styles.emulatorFrame}
            sandbox="allow-scripts allow-same-origin allow-pointer-lock allow-downloads"
            allow="autoplay; gamepad; fullscreen"
        />
    </div>
);
