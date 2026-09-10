/**
 * Which third-party hosts the viewers are allowed to contact, and at what URL.
 *
 * Several viewers reach the public internet at runtime: draw.io's embed
 * editor, a PlantUML rendering server, OpenStreetMap raster tiles, and the
 * WebAudioFont instrument data. On a LAN-only or air-gapped install every one
 * of those used to fail *silently* — a blank iframe, a map with no tiles, a
 * MIDI file that quietly dropped to synth voices — because the URLs were
 * hardcoded and nothing distinguished "off" from "broken".
 *
 * This module is the single place that answers "may I call out, and where to".
 * It is pure: no React, no network. The provider in `ExternalServicesContext`
 * feeds it the administrator's settings; viewers ask
 * `resolveExternalService()` and render `ExternalServiceUnavailable` when the
 * answer is no.
 */

export type ExternalServiceId = 'drawio' | 'plantuml' | 'mapTiles' | 'soundfont';

export const EXTERNAL_SERVICE_IDS: readonly ExternalServiceId[] = [
    'drawio',
    'plantuml',
    'mapTiles',
    'soundfont',
];

export interface ExternalServicesConfig {
    /**
     * Master switch. `false` means no viewer may contact any host other than
     * this application's own origin — including a URL pointed at the LAN,
     * which is still a call out of the page. Administrators running closed
     * networks turn this off and get an explanation in each viewer instead of
     * a hang.
     */
    enabled: boolean;
    /** draw.io embed editor origin, e.g. `https://embed.diagrams.net`. */
    drawioUrl: string;
    /** PlantUML rendering endpoint; the encoded diagram is appended to it. */
    plantumlUrl: string;
    /** Raster tile template with `{z}` / `{x}` / `{y}` placeholders. */
    mapTileUrl: string;
    /** Attribution HTML the tile provider requires. */
    mapTileAttribution: string;
    /** Base URL for WebAudioFont instrument files; `<preset>.js` is appended. */
    soundfontUrl: string;
}

export const DEFAULT_EXTERNAL_SERVICES: ExternalServicesConfig = {
    enabled: true,
    drawioUrl: 'https://embed.diagrams.net',
    plantumlUrl: 'https://www.plantuml.com/plantuml/svg/',
    mapTileUrl: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    mapTileAttribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors',
    soundfontUrl: 'https://surikov.github.io/webaudiofontdata/sound/',
};

const URL_KEY_BY_SERVICE: Record<ExternalServiceId, keyof ExternalServicesConfig> = {
    drawio: 'drawioUrl',
    plantuml: 'plantumlUrl',
    mapTiles: 'mapTileUrl',
    soundfont: 'soundfontUrl',
};

/** The host shown to the user when a service is unreachable or turned off. */
export const externalServiceHost = (url: string): string => {
    try {
        return new URL(url).host;
    } catch {
        return url;
    }
};

/** Origin to hand to `postMessage` / compare `MessageEvent.origin` against. */
export const externalServiceOrigin = (url: string): string | null => {
    try {
        return new URL(url).origin;
    } catch {
        return null;
    }
};

const isUsableUrl = (value: string): boolean => {
    if (!value) return false;
    try {
        const parsed = new URL(value);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
        return false;
    }
};

// An explicitly blanked field turns that one service off, so `''` is a
// meaningful value and must not fall back to the default. Only a missing or
// non-string field does.
const readString = (source: Record<string, unknown>, key: string, fallback: string): string => {
    const value = source[key];
    return typeof value === 'string' ? value.trim() : fallback;
};

/**
 * Accepts the raw shell-config value, which is a JSON string on the wire (the
 * backend stores it the way it stores `ai_endpoints` and `backends`) but may
 * already be an object when it comes from a test or a cached response.
 */
export const normalizeExternalServices = (raw: unknown): ExternalServicesConfig => {
    let source: unknown = raw;

    if (typeof source === 'string') {
        const trimmed = source.trim();
        if (!trimmed) return DEFAULT_EXTERNAL_SERVICES;
        try {
            source = JSON.parse(trimmed);
        } catch {
            // A malformed setting must not silently re-enable the public
            // internet, but it must not brick the viewers either. Keep the
            // defaults, which are what an unconfigured install already had.
            return DEFAULT_EXTERNAL_SERVICES;
        }
    }

    if (!source || typeof source !== 'object' || Array.isArray(source)) {
        return DEFAULT_EXTERNAL_SERVICES;
    }

    const record = source as Record<string, unknown>;
    const enabled = typeof record.enabled === 'boolean' ? record.enabled : DEFAULT_EXTERNAL_SERVICES.enabled;

    return {
        enabled,
        drawioUrl: readString(record, 'drawioUrl', DEFAULT_EXTERNAL_SERVICES.drawioUrl),
        plantumlUrl: readString(record, 'plantumlUrl', DEFAULT_EXTERNAL_SERVICES.plantumlUrl),
        mapTileUrl: readString(record, 'mapTileUrl', DEFAULT_EXTERNAL_SERVICES.mapTileUrl),
        mapTileAttribution: readString(
            record,
            'mapTileAttribution',
            DEFAULT_EXTERNAL_SERVICES.mapTileAttribution
        ),
        soundfontUrl: readString(record, 'soundfontUrl', DEFAULT_EXTERNAL_SERVICES.soundfontUrl),
    };
};

export type ExternalServiceState =
    /** Cleared to call out; `url` is what the viewer should use. */
    | { available: true; url: string; host: string }
    /** The administrator turned external access off for the whole instance. */
    | { available: false; reason: 'disabled' }
    /** External access is allowed but this service has no URL configured. */
    | { available: false; reason: 'unconfigured' };

export const resolveExternalService = (
    config: ExternalServicesConfig,
    service: ExternalServiceId
): ExternalServiceState => {
    if (!config.enabled) return { available: false, reason: 'disabled' };

    const url = config[URL_KEY_BY_SERVICE[service]];
    if (typeof url !== 'string' || !isUsableUrl(url)) {
        return { available: false, reason: 'unconfigured' };
    }

    return { available: true, url, host: externalServiceHost(url) };
};

/** Fills a `{z}/{x}/{y}` raster tile template. */
export const formatTileUrl = (
    template: string,
    coords: { z: number; x: number; y: number }
): string =>
    template
        .replace(/\{z\}/g, String(coords.z))
        .replace(/\{x\}/g, String(coords.x))
        .replace(/\{y\}/g, String(coords.y));
