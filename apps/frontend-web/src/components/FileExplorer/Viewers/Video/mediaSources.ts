import { rewriteManifest, withLocalOnlyLoader } from '../Specialized/hlsManifest';

/**
 * Sources the video element cannot play from a URL by itself: a player
 * library feeds it through Media Source Extensions. `VideoPlayer` takes one as
 * `attach` and keeps its own controls, gestures, keys and transcript
 * (architecture-review-video-source-2026-10-18.md); MPEG-TS and HLS used to
 * play in the browser's bare `<video controls>`.
 *
 * An attach function gets the element and a way to report a failure, starts
 * loading, and returns its undo.
 */
export type AttachMedia = (video: HTMLVideoElement, fail: (message: string) => void) => () => void;

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * MPEG-TS (.m2ts/.mts, AVCHD camcorder clips) and FLV through mpegts.js, which
 * remuxes the stream into fMP4. `url` must be absolute: with its worker the
 * loader runs in a blob: worker, where a root-relative `/api/fs/files/…` has
 * no base and every load failed with "Failed to parse URL".
 */
export const attachMpegts = (url: string, filename: string, unsupported: string): AttachMedia => (video, fail) => {
    let player: { destroy: () => void } | null = null;
    let cancelled = false;
    void (async () => {
        try {
            const { default: mpegts } = await import('mpegts.js');
            if (cancelled) return;
            if (!mpegts.isSupported()) {
                fail(unsupported);
                return;
            }
            const ext = filename.split('.').pop()?.toLowerCase() || '';
            const type = ext === 'flv' ? 'flv' : (ext === 'm2ts' || ext === 'mts' ? 'm2ts' : 'mpegts');
            const instance = mpegts.createPlayer({ type, isLive: false, url }, { lazyLoad: true, enableWorker: true });
            player = instance;
            instance.on(mpegts.Events.ERROR, (errorType: string, errorDetail: string) => fail(`${errorType}: ${errorDetail}`));
            instance.attachMediaElement(video);
            instance.load();
        } catch (error) {
            if (!cancelled) fail(describe(error));
        }
    })();
    return () => {
        cancelled = true;
        try { player?.destroy(); } catch { /* already destroyed */ }
    };
};

export interface HlsManifest {
    text: string;
    /** A location the manifest names, as an app content URL, or null when it is not a sibling file. */
    resolveLocation: (location: string) => string | null;
    /** A nested playlist's text. */
    fetchLocationText: (location: string) => Promise<string | null>;
}

/**
 * An HLS stream through hls.js (or the browser's own HLS). The manifest is
 * rewritten first so that every segment is a sibling file of this app, and
 * the loader refuses anything on another origin whatever the manifest says
 * (hlsManifest.ts).
 */
export const attachHls = (manifest: HlsManifest, unsupported: string): AttachMedia => (video, fail) => {
    let cancelled = false;
    let hls: { destroy: () => void } | null = null;
    const objectUrls: string[] = [];
    void (async () => {
        try {
            const rewritten = await rewriteManifest(manifest.text, manifest.resolveLocation, manifest.fetchLocationText, objectUrls, 0);
            if (cancelled) return;
            const manifestUrl = URL.createObjectURL(new Blob([rewritten], { type: 'application/vnd.apple.mpegurl' }));
            objectUrls.push(manifestUrl);
            const { default: Hls } = await import('hls.js');
            if (cancelled) return;
            if (Hls.isSupported()) {
                // Interstitials are the part of hls.js that loads a second list
                // and a second player from the manifest's tags (SD-79).
                const instance = new Hls({
                    enableWorker: true,
                    enableInterstitialPlayback: false,
                    loader: withLocalOnlyLoader(Hls.DefaultConfig.loader, window.location.origin),
                });
                hls = instance;
                instance.on(Hls.Events.ERROR, (_event, data) => {
                    if (data.fatal) fail(`${data.type}: ${data.details}`);
                });
                instance.loadSource(manifestUrl);
                instance.attachMedia(video);
            } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
                video.src = manifestUrl;
            } else {
                fail(unsupported);
            }
        } catch (error) {
            if (!cancelled) fail(describe(error));
        }
    })();
    return () => {
        cancelled = true;
        try { hls?.destroy(); } catch { /* already destroyed */ }
        objectUrls.forEach((url) => URL.revokeObjectURL(url));
    };
};
