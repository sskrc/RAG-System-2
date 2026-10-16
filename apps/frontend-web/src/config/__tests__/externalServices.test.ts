import { describe, expect, it } from 'vitest';
import {
    DEFAULT_EXTERNAL_SERVICES,
    EXTERNAL_SERVICE_IDS,
    externalServiceUrlKey,
    externalServiceHost,
    externalServiceOrigin,
    externalServicesForSave,
    formatTileUrl,
    normalizeExternalServices,
    resolveExternalService,
} from '../externalServices';

describe('normalizeExternalServices', () => {
    it('returns the defaults for an empty or missing setting', () => {
        expect(normalizeExternalServices('')).toEqual(DEFAULT_EXTERNAL_SERVICES);
        expect(normalizeExternalServices('   ')).toEqual(DEFAULT_EXTERNAL_SERVICES);
        expect(normalizeExternalServices(undefined)).toEqual(DEFAULT_EXTERNAL_SERVICES);
        expect(normalizeExternalServices(null)).toEqual(DEFAULT_EXTERNAL_SERVICES);
    });

    it('keeps the defaults rather than failing closed on malformed JSON', () => {
        // Blacking out draw.io and the maps for everyone because a setting got
        // corrupted is a worse outcome than the behaviour we already shipped.
        expect(normalizeExternalServices('{not json')).toEqual(DEFAULT_EXTERNAL_SERVICES);
        expect(normalizeExternalServices('[1, 2]')).toEqual(DEFAULT_EXTERNAL_SERVICES);
        expect(normalizeExternalServices('"a string"')).toEqual(DEFAULT_EXTERNAL_SERVICES);
        expect(normalizeExternalServices(42)).toEqual(DEFAULT_EXTERNAL_SERVICES);
    });

    it('accepts an already-parsed object', () => {
        expect(normalizeExternalServices({ enabled: false })).toMatchObject({ enabled: false });
    });

    it('fills unspecified fields from the defaults', () => {
        const config = normalizeExternalServices('{"plantumlUrl": "https://uml.internal/svg/"}');
        expect(config.plantumlUrl).toBe('https://uml.internal/svg/');
        expect(config.drawioUrl).toBe(DEFAULT_EXTERNAL_SERVICES.drawioUrl);
        expect(config.enabled).toBe(true);
    });

    it('treats an explicitly blanked field as "off", not as "unset"', () => {
        const config = normalizeExternalServices('{"drawioUrl": "  "}');
        expect(config.drawioUrl).toBe('');
        expect(resolveExternalService(config, 'drawio')).toEqual({
            available: false,
            reason: 'unconfigured',
        });
    });

    it('ignores a non-boolean enabled and non-string URLs', () => {
        const config = normalizeExternalServices({ enabled: 'yes', drawioUrl: 7 });
        expect(config.enabled).toBe(true);
        expect(config.drawioUrl).toBe(DEFAULT_EXTERNAL_SERVICES.drawioUrl);
    });

    it('reads a setting saved before per-feature switches existed as all-on', () => {
        // The backend default and every install configured before 2026-09-13
        // carry no `services` key; that must not switch anything off.
        const config = normalizeExternalServices('{"enabled": true, "plantumlUrl": "https://uml.internal/svg/"}');
        expect(config.services).toEqual({ drawio: true, plantuml: true, mapTiles: true, soundfont: true, geocoding: true, torrent: true });
    });

    it('turns off only the features that are explicitly false', () => {
        const config = normalizeExternalServices({ services: { plantuml: false, mapTiles: 'no', extra: false } });
        expect(config.services).toEqual({ drawio: true, plantuml: false, mapTiles: true, soundfont: true, geocoding: true, torrent: true });
        expect(normalizeExternalServices({ services: [false] }).services.drawio).toBe(true);
    });
});

describe('the reverse geocoder (SR-85)', () => {
    it('keeps its switch and URL through a save from the settings form', () => {
        // The form saves what `normalizeExternalServices` returns; a key it
        // did not know would be dropped, and with it the administrator's
        // choice to switch the server's geocoding off or point it elsewhere.
        const saved = JSON.parse(
            externalServicesForSave('{"services":{"geocoding":false},"geocodingUrl":"http://nominatim.lan/reverse"}')
        );
        expect(saved.services.geocoding).toBe(false);
        expect(saved.geocodingUrl).toBe('http://nominatim.lan/reverse');
        expect(normalizeExternalServices('{}').geocodingUrl).toBe(DEFAULT_EXTERNAL_SERVICES.geocodingUrl);
    });

    it('is off with the master switch, like every viewer', () => {
        expect(resolveExternalService(normalizeExternalServices({ enabled: false }), 'geocoding')).toEqual({
            available: false,
            reason: 'disabled',
        });
    });
});

describe('resolveExternalService', () => {
    it('reports every service as disabled when the master switch is off', () => {
        const config = normalizeExternalServices({ enabled: false });
        for (const service of EXTERNAL_SERVICE_IDS) {
            expect(resolveExternalService(config, service)).toEqual({
                available: false,
                reason: 'disabled',
            });
        }
    });

    it('reports a switched-off feature as disabled while the others stay available', () => {
        const config = normalizeExternalServices({ services: { plantuml: false } });
        expect(resolveExternalService(config, 'plantuml')).toEqual({ available: false, reason: 'disabled' });
        expect(resolveExternalService(config, 'drawio').available).toBe(true);
        // The URL survives the switch, so turning the feature back on needs no re-entry.
        expect(config.plantumlUrl).toBe(DEFAULT_EXTERNAL_SERVICES.plantumlUrl);
    });

    it('reports disabled even when a URL is set — a LAN host is still a call out', () => {
        const config = normalizeExternalServices({
            enabled: false,
            plantumlUrl: 'http://uml.lan/svg/',
        });
        expect(resolveExternalService(config, 'plantuml').available).toBe(false);
    });

    it('returns the URL and its host when available', () => {
        const config = normalizeExternalServices({ mapTileUrl: 'https://tiles.example/{z}/{x}/{y}.png' });
        expect(resolveExternalService(config, 'mapTiles')).toEqual({
            available: true,
            url: 'https://tiles.example/{z}/{x}/{y}.png',
            host: 'tiles.example',
        });
    });

    it('rejects a URL that is not http(s)', () => {
        for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'notaurl', '//example.com']) {
            const config = normalizeExternalServices({ drawioUrl: bad });
            expect(resolveExternalService(config, 'drawio')).toEqual({
                available: false,
                reason: 'unconfigured',
            });
        }
    });
});

describe('URL helpers', () => {
    it('extracts the origin for postMessage checks', () => {
        expect(externalServiceOrigin('https://embed.diagrams.net/?embed=1')).toBe(
            'https://embed.diagrams.net'
        );
        expect(externalServiceOrigin('nonsense')).toBeNull();
    });

    it('falls back to the raw value when a host cannot be parsed', () => {
        expect(externalServiceHost('https://tile.example:8443/a')).toBe('tile.example:8443');
        expect(externalServiceHost('nonsense')).toBe('nonsense');
    });

    it('fills every occurrence of a tile placeholder', () => {
        expect(formatTileUrl('https://t/{z}/{x}/{y}.png?r={z}', { z: 3, x: 1, y: 2 })).toBe(
            'https://t/3/1/2.png?r=3'
        );
    });
});

describe('editing and saving (PA-291)', () => {
    it('keeps the spaces being typed in the form, and trims them once on save', () => {
        const typed = JSON.stringify({ ...DEFAULT_EXTERNAL_SERVICES, mapTileAttribution: '© OpenStreetMap ' });
        expect(normalizeExternalServices(typed, { trim: false }).mapTileAttribution).toBe('© OpenStreetMap ');
        expect(normalizeExternalServices(typed).mapTileAttribution).toBe('© OpenStreetMap');
        expect(JSON.parse(externalServicesForSave(typed)).mapTileAttribution).toBe('© OpenStreetMap');
    });

    it('leaves an empty setting empty', () => {
        expect(externalServicesForSave('')).toBe('');
    });
});

// security-review-fixes-2026-10-10.md SD-81: a .torrent names its own trackers, so
// the viewer has a switch and no URL.
describe('the torrent service', () => {
    it('is cleared to connect with no URL of its own', () => {
        expect(resolveExternalService(normalizeExternalServices({}), 'torrent')).toEqual({ available: true, url: '', host: '' });
    });

    it('follows the master switch and its own switch', () => {
        expect(resolveExternalService(normalizeExternalServices({ enabled: false }), 'torrent')).toEqual({
            available: false,
            reason: 'disabled',
        });
        expect(resolveExternalService(normalizeExternalServices({ services: { torrent: false } }), 'torrent')).toEqual({
            available: false,
            reason: 'disabled',
        });
    });

    it('is on in a setting written before it existed', () => {
        expect(normalizeExternalServices('{"services":{"plantuml":false}}').services.torrent).toBe(true);
        expect(externalServiceUrlKey('torrent')).toBeNull();
    });
});
