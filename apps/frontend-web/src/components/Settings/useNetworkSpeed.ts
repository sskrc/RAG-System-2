import { useCallback, useEffect, useState } from 'react';
import { apiFetch, apiUrl, routes } from '../../lib/api';

/** The Network Information API, where the browser has it (Chromium). */
interface NetworkInformation extends EventTarget {
    saveData?: boolean;
    effectiveType?: string;
    type?: string;
    downlink?: number;
}

const networkInformation = (): NetworkInformation | undefined =>
    (navigator as Navigator & { connection?: NetworkInformation }).connection;

const downlinkOf = (connection: NetworkInformation | undefined): number | null =>
    typeof connection?.downlink === 'number' && connection.downlink > 0 ? Number(connection.downlink.toFixed(2)) : null;

/**
 * The settings page's network readout: what the browser says about the
 * connection, and the speed of a small download from the server, measured
 * when the page opens, when the connection changes, and on request
 * (architecture-review-ui-shell-2026-10-18.md). It ran in the signed-in
 * user's context, for every page, though only the settings page shows it.
 */
export const useNetworkSpeed = () => {
    const [speedMbps, setSpeedMbps] = useState<number | null>(null);
    /** Whether `speedMbps` is of the download, or the browser's own guess. */
    const [measured, setMeasured] = useState(false);
    const [saveData, setSaveData] = useState<boolean | null>(null);
    const [effectiveType, setEffectiveType] = useState<string | null>(null);
    const [connectionType, setConnectionType] = useState<string | null>(null);

    const measure = useCallback(async () => {
        const connection = networkInformation();
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
            // 1) What the browser knows, for no traffic.
            if (typeof connection?.saveData === 'boolean') setSaveData(connection.saveData);
            if (typeof connection?.effectiveType === 'string') setEffectiveType(connection.effectiveType);
            if (typeof connection?.type === 'string') setConnectionType(connection.type);
            // Save-Data or a very slow network: no download.
            if (connection?.saveData || ['slow-2g', '2g', '3g'].includes(connection?.effectiveType ?? '')) {
                setMeasured(false);
                setSpeedMbps(downlinkOf(connection));
                return;
            }

            // 2) A small download: the endpoint sends 100 KB of random bytes.
            const controller = new AbortController();
            // Over the body too: a download that stops halfway must end.
            timeout = setTimeout(() => controller.abort(), 5000);
            const startTime = performance.now();
            const res = await apiFetch(apiUrl(routes.systemSpeedTest), {
                method: 'GET',
                headers: {
                    'Cache-Control': 'no-cache',
                    'Accept-Encoding': 'identity',
                },
                cache: 'no-store',
                signal: controller.signal,
            });
            if (!res.ok) throw new Error(`Speed test failed: status ${res.status}`);
            const buffer = await res.arrayBuffer();
            const durationMs = performance.now() - startTime;

            // The on-wire size, when the browser reports it.
            let sizeBytes = buffer.byteLength;
            const entries = performance.getEntriesByName(apiUrl(routes.systemSpeedTest));
            const last = entries[entries.length - 1] as PerformanceResourceTiming | undefined;
            if (last?.transferSize) sizeBytes = last.transferSize;
            if (sizeBytes === 0 || durationMs === 0) throw new Error('Empty speed-test response');

            setMeasured(true);
            setSpeedMbps(Number(((sizeBytes * 8) / (durationMs / 1000) / 1_000_000).toFixed(2)));
        } catch (error) {
            console.error('Speed test failed:', error);
            setMeasured(false);
            setSpeedMbps(downlinkOf(connection));
        } finally {
            clearTimeout(timeout);
        }
    }, []);

    useEffect(() => {
        void measure();
        const connection = networkInformation();
        const remeasure = () => void measure();
        connection?.addEventListener?.('change', remeasure);
        return () => connection?.removeEventListener?.('change', remeasure);
    }, [measure]);

    return { speedMbps, measured, saveData, effectiveType, connectionType, measure };
};
