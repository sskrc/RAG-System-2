import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Loader2 } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';

// Flash player via Ruffle (WebAssembly). The Ruffle runtime is vendored under
// /libs/ruffle/ (see public/libs/ruffle) because its wasm chunks resolve
// relative to the ruffle.js script URL.

interface SwfPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
    compact?: boolean;
}

interface RufflePlayerElement extends HTMLElement {
    ruffle(): {
        load(options: { url: string; autoplay?: string; unmuteOverlay?: string }): Promise<void>;
    };
}

interface RuffleApi {
    newest(): { createPlayer(): RufflePlayerElement } | null;
}

declare global {
    interface Window {
        RufflePlayer?: RuffleApi & { config?: Record<string, unknown> };
    }
}

let ruffleScriptPromise: Promise<void> | null = null;

const loadRuffleRuntime = (): Promise<void> => {
    if (window.RufflePlayer?.newest?.()) return Promise.resolve();
    if (!ruffleScriptPromise) {
        ruffleScriptPromise = new Promise((resolve, reject) => {
            window.RufflePlayer = window.RufflePlayer || ({} as Window['RufflePlayer']);
            if (window.RufflePlayer) {
                window.RufflePlayer.config = { publicPath: '/libs/ruffle/', autoplay: 'on', unmuteOverlay: 'visible' };
            }
            const script = document.createElement('script');
            script.src = '/libs/ruffle/ruffle.js';
            script.onload = () => resolve();
            script.onerror = () => {
                ruffleScriptPromise = null;
                reject(new Error('Failed to load the Ruffle runtime'));
            };
            document.head.appendChild(script);
        });
    }
    return ruffleScriptPromise;
};

const SwfPreview: React.FC<SwfPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const containerRef = useRef<HTMLDivElement>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        let cancelled = false;
        let player: RufflePlayerElement | null = null;
        setLoading(true);
        setError(null);

        (async () => {
            try {
                await loadRuffleRuntime();
                if (cancelled) return;

                const ruffle = window.RufflePlayer?.newest();
                if (!ruffle) throw new Error('Ruffle runtime is unavailable');

                player = ruffle.createPlayer();
                player.style.width = '100%';
                player.style.height = '100%';
                const container = containerRef.current;
                if (!container) return;
                container.innerHTML = '';
                container.appendChild(player);

                await player.ruffle().load({
                    url: buildContentUrl(fileUuid, shareToken),
                    autoplay: 'on',
                    unmuteOverlay: 'visible',
                });
                if (!cancelled) setLoading(false);
            } catch (e) {
                if (!cancelled) {
                    setError(e instanceof Error ? e.message : String(e));
                    setLoading(false);
                }
            }
        })();

        return () => {
            cancelled = true;
            player?.remove();
        };
    }, [fileUuid, shareToken, filename]);

    return (
        <div style={{ width: '100%', height: '100%', position: 'relative', background: '#000' }}>
            {loading && (
                <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 'var(--space-5)', color: 'var(--text-muted)', zIndex: 1 }}>
                    <Loader2 size={24} className="animate-spin" />
                    <span>{t('preview.loadingPreview')}</span>
                </div>
            )}
            {error && (
                <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 'var(--space-5)', color: 'var(--text-muted)', zIndex: 1, padding: 'var(--space-8)', textAlign: 'center' }}>
                    <AlertCircle size={32} />
                    <span>{error}</span>
                </div>
            )}
            <div ref={containerRef} style={{ width: '100%', height: '100%' }} />
        </div>
    );
};

export default SwfPreview;
