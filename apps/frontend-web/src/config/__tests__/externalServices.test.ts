import { describe, expect, it } from 'vitest';
import {
    DEFAULT_EXTERNAL_SERVICES,
    EXTERNAL_SERVICE_IDS,
    externalServiceHost,
    externalServiceOrigin,
    externalServiceUrlKey,
    formatTileUrl,
    resolveExternalService,
    trimExternalServices,
    type ExternalServicesConfig,
} from '../externalServices';

/** The defaults with `patch` over them (its switches over the default switches). */
const settings = (
    patch: Partial<Omit<ExternalServicesConfig, 'services'>> & { services?: Partial<ExternalServicesConfig['services']> } = {},
): ExternalServicesConfig => ({
    ...DEFAULT_EXTERNAL_SERVICES,
    ...patch,
    services: { ...DEFAULT_EXTERNAL_SERVICES.services, ...patch.services },
});

describe('the services', () => {
    it('are the switches the backend has', () => {
        expect(EXTERNAL_SERVICE_IDS).toEqual(['drawio', 'plantuml', 'mapTiles', 'soundfont', 'geocoding', 'torrent']);
    });
});

describe('resolveExternalService', () => {
    it('reports every service as disabled when the master switch is off', () => {
        const config = settings({ enabled: false });
        for (const service of EXTERNAL_SERVICE_IDS) {
            expect(resolveExternalService(config, service)).toEqual({ available: false, reason: 'disabled' });
        }
    });

    it('reports a switched-off feature as disabled while the others stay available', () => {
        const config = settings({ services: { plantuml: false } });
        expect(resolveExternalService(config, 'plantuml')).toEqual({ available: false, reason: 'disabled' });
        expect(resolveExternalService(config, 'drawio').available).toBe(true);
        // The URL survives the switch, so turning the feature back on needs no re-entry.
        expect(config.plantumlUrl).toBe(DEFAULT_EXTERNAL_SERVICES.plantumlUrl);
    });

    it('reports disabled even when a URL is set — a LAN host is still a call out', () => {
        expect(resolveExternalService(settings({ enabled: false, plantumlUrl: 'http://uml.lan/svg/' }), 'plantuml').available).toBe(false);
    });

    it('returns the URL and its host when available', () => {
        expect(resolveExternalService(settings({ mapTileUrl: ' https://tiles.example/{z}/{x}/{y}.png ' }), 'mapTiles')).toEqual({
            available: true,
            url: 'https://tiles.example/{z}/{x}/{y}.png',
            host: 'tiles.example',
        });
    });

    it('treats a blanked or non-http(s) URL as not configured', () => {
        for (const bad of ['', '  ', 'javascript:alert(1)', 'file:///etc/passwd', 'notaurl', '//example.com']) {
            expect(resolveExternalService(settings({ drawioUrl: bad }), 'drawio')).toEqual({ available: false, reason: 'unconfigured' });
        }
    });

    // SR-85: the server's geocoder answers to the same master switch.
    it('turns the reverse geocoder off with the master switch, like every viewer', () => {
        expect(resolveExternalService(settings({ enabled: false }), 'geocoding')).toEqual({ available: false, reason: 'disabled' });
    });
});

describe('URL helpers', () => {
    it('extracts the origin for postMessage checks', () => {
        expect(externalServiceOrigin('https://embed.diagrams.net/?embed=1')).toBe('https://embed.diagrams.net');
        expect(externalServiceOrigin('nonsense')).toBeNull();
    });

    it('falls back to the raw value when a host cannot be parsed', () => {
        expect(externalServiceHost('https://tile.example:8443/a')).toBe('tile.example:8443');
        expect(externalServiceHost('nonsense')).toBe('nonsense');
    });

    it('fills every occurrence of a tile placeholder', () => {
        expect(formatTileUrl('https://t/{z}/{x}/{y}.png?r={z}', { z: 3, x: 1, y: 2 })).toBe('https://t/3/1/2.png?r=3');
    });
});

describe('saving (PA-291)', () => {
    it('keeps the spaces being typed in the form, and trims them once on save', () => {
        const typed = settings({ mapTileAttribution: '© OpenStreetMap ', geocodingUrl: ' http://nominatim.lan/reverse ' });
        expect(typed.mapTileAttribution).toBe('© OpenStreetMap ');
        const saved = trimExternalServices(typed);
        expect(saved.mapTileAttribution).toBe('© OpenStreetMap');
        // The server's geocoder keeps its URL and switch through a save (SR-85).
        expect(saved.geocodingUrl).toBe('http://nominatim.lan/reverse');
        expect(trimExternalServices(settings({ services: { geocoding: false } })).services.geocoding).toBe(false);
    });
});

// security-review-fixes-2026-10-10.md SD-81: a .torrent names its own trackers, so
// the viewer has a switch and no URL.
describe('the torrent service', () => {
    it('is cleared to connect with no URL of its own', () => {
        expect(resolveExternalService(settings(), 'torrent')).toEqual({ available: true, url: '', host: '' });
        expect(externalServiceUrlKey('torrent')).toBeNull();
    });

    it('follows the master switch and its own switch', () => {
        expect(resolveExternalService(settings({ enabled: false }), 'torrent')).toEqual({ available: false, reason: 'disabled' });
        expect(resolveExternalService(settings({ services: { torrent: false } }), 'torrent')).toEqual({ available: false, reason: 'disabled' });
    });
});
