/**
 * HLS manifests as the playlist preview plays them (PlaylistPreview.tsx).
 */

/** A URL with a scheme of its own (`https://…`), not a sibling file. */
export const isExternalUrl = (value: string) => /^[a-z][a-z0-9+.-]*:\/\//i.test(value);

// Rewrite every URI in the manifest to an app content URL (or, for nested
// variant playlists, to a blob of the recursively rewritten manifest) so that
// hls.js can play segments stored as sibling files.
export const rewriteManifest = async (
    text: string,
    resolveLocation: (location: string) => string | null,
    fetchLocationText: (location: string) => Promise<string | null>,
    objectUrls: string[],
    depth: number,
): Promise<string> => {
    const rewriteUri = async (uri: string): Promise<string> => {
        if (uri.startsWith('data:') || uri.startsWith('blob:')) return uri;
        // A segment, playlist or key on another server is not fetched: hls.js
        // would load it the moment the manifest is (SC-67). An empty `data:`
        // keeps the playlist's shape; that part simply fails to play.
        if (isExternalUrl(uri)) return 'data:,';
        if (/\.m3u8?$/i.test(uri.split('?')[0]) && depth < 2) {
            const nested = await fetchLocationText(uri);
            if (nested !== null) {
                const rewritten = await rewriteManifest(nested, resolveLocation, fetchLocationText, objectUrls, depth + 1);
                const url = URL.createObjectURL(new Blob([rewritten], { type: 'application/vnd.apple.mpegurl' }));
                objectUrls.push(url);
                return url;
            }
        }
        return resolveLocation(uri) || uri;
    };

    const lines = text.split('\n');
    const output: string[] = [];
    for (const rawLine of lines) {
        const line = rawLine.replace(/\r$/, '');
        if (!line.trim()) { output.push(line); continue; }
        if (line.startsWith('#')) {
            const uriAttr = line.match(/URI="([^"]+)"/);
            if (uriAttr) {
                output.push(line.replace(uriAttr[0], `URI="${await rewriteUri(uriAttr[1])}"`));
            } else {
                output.push(line);
            }
            continue;
        }
        output.push(await rewriteUri(line.trim()));
    }
    return output.join('\n');
};
