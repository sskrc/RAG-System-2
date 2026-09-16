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
        // Ruffle paints the movie itself, so the box it fills is a media stage
        // and keeps the fixed `--media-ground` the old `#000` was reaching
        // for - a Flash frame is judged against a constant, not against the
        // chrome of the week. Only the width and height stay inline: `.vw-stage`
        // is written to be a flex item and carries no size of its own.
        <div className="vw-stage" style={{ width: '100%', height: '100%' }}>
            {/* Both states use `.status-pane` directly rather than <StatusPane>
                because they need the z-index: Ruffle's player element sets its
                own positioning, and tree order would otherwise let it paint
                over a sibling overlay that carries no stacking order. `--filled`
                is new - these panels used to print `--text-muted` straight onto
                the black stage, which is dark-on-dark once the theme is light,
                and the stage is empty in both states anyway. */}
            {loading && (
                <div className="status-pane status-pane--on-media status-pane--overlay" style={{ zIndex: 1 }}>
                    <Loader2 size={24} className="animate-spin" />
                    <span>{t('preview.loadingPreview')}</span>
                </div>
            )}
            {error && (
                <div className="status-pane status-pane--on-media status-pane--overlay status-pane--stacked status-pane--padded status-pane--error" style={{ zIndex: 1 }}>
                    <AlertCircle size={32} />
                    <span>{error}</span>
                </div>
            )}
            <div ref={containerRef} style={{ width: '100%', height: '100%' }} />
        </div>
    );
};

export default SwfPreview;
