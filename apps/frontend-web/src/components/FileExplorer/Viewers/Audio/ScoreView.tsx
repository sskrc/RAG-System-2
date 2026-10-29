import React, { useEffect, useRef, useState } from 'react';
import { OpenSheetMusicDisplay } from 'opensheetmusicdisplay';
import styles from './ScoreView.module.css';

interface ScoreViewProps {
    xmlContent: string;
    currentTick?: number;
    ppq?: number;
}

const ScoreView: React.FC<ScoreViewProps> = ({ xmlContent, currentTick, ppq }) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const osmdRef = useRef<OpenSheetMusicDisplay | null>(null);
    const [isLoaded, setIsLoaded] = useState(false);
    const [error, setError] = useState<string | null>(null);
    // Reset the load/error state during render when a new score arrives, so the
    // loading placeholder shows before the effect below starts loading it.
    const [prevXmlContent, setPrevXmlContent] = useState(xmlContent);
    if (prevXmlContent !== xmlContent) {
        setPrevXmlContent(xmlContent);
        setIsLoaded(false);
        setError(null);
    }

    useEffect(() => {
        const container = containerRef.current;
        if (!container) return;

        let dead = false;
        container.innerHTML = '';

        const osmd = new OpenSheetMusicDisplay(container, {
            autoResize: true,
            drawTitle: false,
            drawSubtitle: false,
            drawComposer: false,
            drawLyricist: false,
            drawMetronomeMarks: true,
            drawingParameters: 'compacttight', // Use compact layout
        });

        // A section's rehearsal mark sits higher than OSMD puts it, above the
        // chord symbol of the same bar instead of over it (a lead sheet's
        // sections and chords, as YuE2's scores have them).
        osmd.EngravingRules.RehearsalMarkYOffset = 25;
        osmdRef.current = osmd;

        osmd.load(xmlContent).then(() => {
            if (dead) return;
            osmd.render();
            setIsLoaded(true);
        }).catch(err => {
            console.error('OSMD load error:', err);
            if (!dead) {
                setError(err instanceof Error ? err.message : String(err));
                setIsLoaded(false);
            }
        });

        return () => {
            dead = true;
            try {
                osmd.clear();
            } catch {
                // OSMD may not be ready yet.
            }
            container.innerHTML = '';
        };
    }, [xmlContent]);

    // Playback cursor synchronization (optional but nice)
    useEffect(() => {
        const osmd = osmdRef.current;
        if (!osmd || !isLoaded || currentTick === undefined || ppq === undefined) return;

        // Note: Basic cursor sync is complex with OSMD without a specialized player wrapper,
        // but we can try a simple mapping if needed later.
        // For now, we focus on rendering.
    }, [currentTick, isLoaded, ppq]);

    return (
        // The score is engraved on a page, so this pane is PAPER: opensheetmusicdisplay
        // draws black noteheads and staff lines into the container below and has no
        // idea a theme exists, so the page has to stay a page. `data-theme="light"`
        // re-points every token inside the island rather than pinning a literal
        // white, which also keeps the loading and error lines legible on it.
        <div data-theme="light" className={styles.scorePage}>
            {!isLoaded && (
                <div className={`${styles.loadStatus} ${error ? styles.loadStatusFailed : styles.loadStatusLoading}`}>
                    {error ? `楽譜を表示できませんでした: ${error}` : '楽譜を読み込み中...'}
                </div>
            )}
            <div ref={containerRef} className={styles.scoreMount} />
        </div>
    );
};

export default ScoreView;
