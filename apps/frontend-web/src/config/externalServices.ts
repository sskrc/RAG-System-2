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

/**
 * `torrent` is the one service with no URL of its own: a .torrent file names
 * its trackers (WebSocket hosts the browser connects to and sends a WebRTC
 * offer), so what the administrator decides is whether the viewer may connect
 * at all, not where to (SD-81, security-review-2026-10-10.md).
 */
export type ExternalServiceId = 'drawio' | 'plantuml' | 'mapTiles' | 'soundfont' | 'geocoding' | 'torrent';

export const EXTERNAL_SERVICE_IDS: readonly ExternalServiceId[] = [
    'drawio',
    'plantuml',
    'mapTiles',
    'soundfont',
    'geocoding',
    'torrent',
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
    /**
     * Per-feature switches under the master switch. Each one names a feature
     * that sends part of a user's file to the host (the PlantUML source, the
     * draw.io XML, a photo's coordinates), so an administrator can keep the
     * public defaults for some and refuse others. A feature that is off keeps
     * its URL, so turning it back on is one click — unlike blanking the URL,
     * which was the only per-service "off" before 2026-09-13. Settings written
     * before then have no `services` key, which reads as all-on.
     */
    services: Record<ExternalServiceId, boolean>;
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
    /**
     * Nominatim `reverse` endpoint the *server* sends photo coordinates to for
     * place names (security-review-fixes-2026-10-06.md SR-85). No viewer uses it;
     * it lives here so the same switches stop it and the same panel
     * discloses it. The public shell config leaves it out.
     */
    geocodingUrl: string;
}

export const DEFAULT_EXTERNAL_SERVICES: ExternalServicesConfig = {
    enabled: true,
    services: { drawio: true, plantuml: true, mapTiles: true, soundfont: true, geocoding: true, torrent: true },
    drawioUrl: 'https://embed.diagrams.net',
    plantumlUrl: 'https://www.plantuml.com/plantuml/svg/',
    mapTileUrl: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    mapTileAttribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors',
    soundfontUrl: 'https://surikov.github.io/webaudiofontdata/sound/',
    geocodingUrl: 'https://nominatim.openstreetmap.org/reverse',
};

export type ExternalServiceUrlKey = 'drawioUrl' | 'plantumlUrl' | 'mapTileUrl' | 'soundfontUrl' | 'geocodingUrl';

const URL_KEY_BY_SERVICE: Record<Exclude<ExternalServiceId, 'torrent'>, ExternalServiceUrlKey> = {
    drawio: 'drawioUrl',
    plantuml: 'plantumlUrl',
    mapTiles: 'mapTileUrl',
    soundfont: 'soundfontUrl',
    geocoding: 'geocodingUrl',
};

/**
 * Which URL field a service reads; the settings UI uses it to show the
 * destination. `null` for a service whose destination is not a setting
 * (`torrent`: the file names it).
 */
export const externalServiceUrlKey = (service: ExternalServiceId): ExternalServiceUrlKey | null =>
    service === 'torrent' ? null : URL_KEY_BY_SERVICE[service];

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
const readString = (source: Record<string, unknown>, key: string, fallback: string, trim: boolean): string => {
    const value = source[key];
    if (typeof value !== 'string') return fallback;
    return trim ? value.trim() : value;
};

export interface NormalizeExternalServicesOptions {
    /**
     * Default true. The settings form passes false so a field keeps what is
     * being typed: trimming each keystroke ate the space before the next word
     * of a map attribution (PA-291). The value is trimmed once on save
     * (`externalServicesForSave`) and again whenever it is read for use.
     */
    trim?: boolean;
}

/**
 * Accepts the raw shell-config value, which is a JSON string on the wire (the
 * backend stores it the way it stores `ai_endpoints` and `backends`) but may
 * already be an object when it comes from a test or a cached response.
 */
export const normalizeExternalServices = (
    raw: unknown,
    { trim = true }: NormalizeExternalServicesOptions = {}
): ExternalServicesConfig => {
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

    // Anything but an explicit `false` keeps a feature on: older settings have
    // no `services` at all, and a partial object must not switch off the
    // features it does not mention.
    const rawServices =
        record.services && typeof record.services === 'object' && !Array.isArray(record.services)
            ? (record.services as Record<string, unknown>)
            : {};
    const services = Object.fromEntries(
        EXTERNAL_SERVICE_IDS.map((id) => [id, rawServices[id] !== false])
    ) as Record<ExternalServiceId, boolean>;

    return {
        enabled,
        services,
        drawioUrl: readString(record, 'drawioUrl', DEFAULT_EXTERNAL_SERVICES.drawioUrl, trim),
        plantumlUrl: readString(record, 'plantumlUrl', DEFAULT_EXTERNAL_SERVICES.plantumlUrl, trim),
        mapTileUrl: readString(record, 'mapTileUrl', DEFAULT_EXTERNAL_SERVICES.mapTileUrl, trim),
        mapTileAttribution: readString(
            record,
            'mapTileAttribution',
            DEFAULT_EXTERNAL_SERVICES.mapTileAttribution,
            trim
        ),
        soundfontUrl: readString(record, 'soundfontUrl', DEFAULT_EXTERNAL_SERVICES.soundfontUrl, trim),
        geocodingUrl: readString(record, 'geocodingUrl', DEFAULT_EXTERNAL_SERVICES.geocodingUrl, trim),
    };
};

/**
 * The setting as it is stored: each field trimmed, once. An empty setting
 * stays empty (the backend's default), rather than becoming the defaults
 * spelled out.
 */
export const externalServicesForSave = (raw: string): string =>
    raw.trim() ? JSON.stringify(normalizeExternalServices(raw)) : raw;

export type ExternalServiceState =
    /**
     * Cleared to call out; `url` is what the viewer should use. A service with
     * no URL setting (`torrent`) has an empty `url` and `host`: whether to
     * connect is the only question, and the destination is the file's.
     */
    | { available: true; url: string; host: string }
    /** The administrator turned external access off — for the whole instance, or for this feature. */
    | { available: false; reason: 'disabled' }
    /** External access is allowed but this service has no URL configured. */
    | { available: false; reason: 'unconfigured' };

export const resolveExternalService = (
    config: ExternalServicesConfig,
    service: ExternalServiceId
): ExternalServiceState => {
    if (!config.enabled || !config.services[service]) return { available: false, reason: 'disabled' };

    const urlKey = externalServiceUrlKey(service);
    if (urlKey === null) return { available: true, url: '', host: '' };

    const url = config[urlKey];
    if (!isUsableUrl(url)) {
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
