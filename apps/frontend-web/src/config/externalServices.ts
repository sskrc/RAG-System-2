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

import { DEFAULT_EXTERNAL_SERVICES } from '../types/settings.generated';
import type { ExternalServiceSwitches, ExternalServices } from '../types/settings.generated';

/**
 * The setting, as the backend's `common::external_services` types it (the
 * type and its defaults are made from there). `enabled` is the master switch;
 * `services` holds each feature's own switch, and a feature that is off keeps
 * its URL; a blanked URL turns its one feature off. `geocodingUrl` is the
 * backend's: the public shell configuration sends it blank (SR-85).
 */
export type ExternalServicesConfig = ExternalServices;

/**
 * `torrent` is the one service with no URL of its own: a .torrent file names
 * its trackers (WebSocket hosts the browser connects to and sends a WebRTC
 * offer), so what the administrator decides is whether the viewer may connect
 * at all, not where to (SD-81, security-review-2026-10-10.md).
 */
export type ExternalServiceId = keyof ExternalServiceSwitches;

export const EXTERNAL_SERVICE_IDS = Object.keys(DEFAULT_EXTERNAL_SERVICES.services) as ExternalServiceId[];

export { DEFAULT_EXTERNAL_SERVICES };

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

/**
 * The setting as it is saved: each field trimmed, once. The form keeps what
 * is typed, spaces included: trimming each keystroke ate the space before the
 * next word of a map attribution (PA-291).
 */
export const trimExternalServices = (config: ExternalServicesConfig): ExternalServicesConfig => ({
    ...config,
    drawioUrl: config.drawioUrl.trim(),
    plantumlUrl: config.plantumlUrl.trim(),
    mapTileUrl: config.mapTileUrl.trim(),
    mapTileAttribution: config.mapTileAttribution.trim(),
    soundfontUrl: config.soundfontUrl.trim(),
    geocodingUrl: config.geocodingUrl.trim(),
});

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

    const url = config[urlKey].trim();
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
