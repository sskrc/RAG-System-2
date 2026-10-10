/**
 * HLS manifests as the playlist preview plays them (PlaylistPreview.tsx).
 *
 * hls.js loads whatever the manifest names, from the browser of whoever opened
 * the file, the moment it is given the manifest (SC-67, SD-79). So the rewrite
 * below reads a tag the way hls.js does, and a second guard in the loader
 * (`withLocalOnlyLoader`) refuses a request to another origin whatever the
 * manifest said.
 */
import type { HlsConfig, LoaderCallbacks, LoaderConfiguration, LoaderContext } from 'hls.js';

/** A URL with a scheme of its own (`https://…`), not a sibling file. */
export const isExternalUrl = (value: string) => /^[a-z][a-z0-9+.-]*:\/\//i.test(value);

// The attribute list as hls.js splits it (src/utils/attr-list.ts ATTR_LIST_REGEX):
// a value may be unquoted, and an attribute written twice is read last-wins.
// Same expression on purpose - what the rewrite sees is what the player sees.
const ATTRIBUTE_LIST = /(.+?)=(".*?"|.*?)(?:,|$)/g;

/** Attributes that name a place to load from: `URI`, `SERVER-URI`, `X-ASSET-URI`, `X-ASSET-LIST`… */
const isLocationAttribute = (name: string) => /URI|URL|^X-ASSET-LIST$/i.test(name.trim());

/**
 * Something hls.js could take for an address that is still in the text we kept:
 * a scheme (`https://`), `//host`, or the backslash spellings a URL parser
 * reads as slashes.
 */
const looksLikeAddress = (text: string) => /[a-z][a-z0-9+.-]*:\/\/|[\\/]{2}/i.test(text);

/**
 * A `data:` or `blob:` URI that is only an address: no whitespace (a second
 * tag cannot ride behind it on the same line), no `#`, no quote, no variable
 * reference (`{$name}` is substituted after the rewrite).
 */
const isInlineUri = (uri: string) => /^(?:data|blob):[^\s#"{]*$/i.test(uri);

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
        if (/^(?:data|blob):/i.test(uri)) return isInlineUri(uri) ? uri : 'data:,';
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

    // The attributes of one tag line. Every attribute that names a place is
    // rewritten, quoted or not and however often it repeats (hls.js keeps the
    // last). What is left of the line - names, other attributes, the text
    // between - must not look like an address, or the whole line goes (SD-79):
    // hls.js finds a multivariant tag anywhere on a line, so an address hiding
    // in text the attribute split does not reach is still read by it.
    const rewriteAttributes = async (attributes: string): Promise<string | null> => {
        let kept = '';
        let output = '';
        let last = 0;
        ATTRIBUTE_LIST.lastIndex = 0;
        for (let match = ATTRIBUTE_LIST.exec(attributes); match !== null; match = ATTRIBUTE_LIST.exec(attributes)) {
            const valueStart = match.index + match[1].length + 1;
            const value = match[2];
            if (!isLocationAttribute(match[1])) continue;
            const quoted = value.startsWith('"') && value.lastIndexOf('"') === value.length - 1;
            const uri = quoted ? value.slice(1, -1) : value;
            const between = attributes.slice(last, valueStart);
            kept += between;
            output += between + `"${await rewriteUri(uri)}"`;
            last = valueStart + value.length;
        }
        const rest = attributes.slice(last);
        kept += rest;
        return looksLikeAddress(kept) ? null : output + rest;
    };

    // hls.js ends a line at \r, \n, U+2028 and U+2029 alike (`.` stops at all four).
    const lines = text.split(/\r\n|[\r\n\u2028\u2029]/);
    const output: string[] = [];
    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) { output.push(rawLine); continue; }
        if (!line.startsWith('#')) {
            output.push(await rewriteUri(line));
            continue;
        }
        const colon = line.indexOf(':');
        if (colon < 0) { output.push(line); continue; }
        // The title after an #EXTINF duration is free text hls.js never uses.
        if (line.startsWith('#EXTINF:')) {
            output.push(`#EXTINF:${/^\s*-?[\d.]*/.exec(line.slice(colon + 1))?.[0].trim() ?? ''},`);
            continue;
        }
        const attributes = looksLikeAddress(line.slice(0, colon)) ? null : await rewriteAttributes(line.slice(colon + 1));
        // Replaced by a comment, not removed: the lines around it keep their count.
        output.push(attributes === null ? '#' : `${line.slice(0, colon + 1)}${attributes}`);
    }
    return output.join('\n');
};

/** The origin's own, `data:`, or a `blob:` this origin made - the only places a preview may load from. */
export const isLocalHlsUrl = (url: string, origin: string): boolean => {
    try {
        const parsed = new URL(url, origin);
        return parsed.protocol === 'data:' || parsed.origin === origin;
    } catch {
        return false;
    }
};

/**
 * hls.js's own loader, except that a request to anywhere but this origin,
 * `data:` or a `blob:` of this origin fails. The rewrite above keeps such an
 * address out of the manifest; this holds when it misses one (a tag hls.js
 * reads in a way the rewrite does not, SD-79).
 */
export const withLocalOnlyLoader = (Base: HlsConfig['loader'], origin: string): HlsConfig['loader'] =>
    class LocalOnlyLoader extends Base {
        load(context: LoaderContext, config: LoaderConfiguration, callbacks: LoaderCallbacks<LoaderContext>) {
            if (!isLocalHlsUrl(context.url, origin)) {
                this.context = context;
                callbacks.onError({ code: 0, text: 'blocked: not on this origin' }, context, null, this.stats);
                return;
            }
            super.load(context, config, callbacks);
        }
    };
