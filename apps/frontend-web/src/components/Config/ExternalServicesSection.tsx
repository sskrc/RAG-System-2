import React, { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Globe, ShieldAlert } from 'lucide-react';
import {
    DEFAULT_EXTERNAL_SERVICES,
    EXTERNAL_SERVICE_IDS,
    externalServiceHost,
    externalServiceUrlKey,
    normalizeExternalServices,
    type ExternalServiceId,
    type ExternalServicesConfig,
} from '../../config';

/**
 * Administrator controls for the third-party hosts the viewers may contact.
 *
 * Kept as its own section (and its own file) because the setting travels as
 * one JSON blob: the form edits a parsed copy and hands back a re-serialized
 * string, which does not fit the `handleChange`-by-name pattern the rest of
 * `UnifiedConfigForm` uses.
 */

interface Props {
    /** The raw `external_services` JSON from the config. */
    value: string;
    onChange: (next: string) => void;
    padding: string;
    isMobile: boolean;
}

type UrlField = {
    key: Extract<
        keyof ExternalServicesConfig,
        'drawioUrl' | 'plantumlUrl' | 'mapTileUrl' | 'soundfontUrl' | 'mapTileAttribution'
    >;
    labelKey: string;
    fallbackLabel: string;
    descriptionKey: string;
    fallbackDescription: string;
};

const FIELDS: UrlField[] = [
    {
        key: 'drawioUrl',
        labelKey: 'settings.externalServices.drawioUrl',
        fallbackLabel: 'draw.io embed editor',
        descriptionKey: 'settings.externalServices.drawioUrlDesc',
        fallbackDescription: 'Used to open .drawio diagrams. Point this at a self-hosted draw.io to keep editing offline.',
    },
    {
        key: 'plantumlUrl',
        labelKey: 'settings.externalServices.plantumlUrl',
        fallbackLabel: 'PlantUML server',
        descriptionKey: 'settings.externalServices.plantumlUrlDesc',
        fallbackDescription: 'Renders PlantUML blocks in Markdown. The encoded diagram is appended to this URL.',
    },
    {
        key: 'mapTileUrl',
        labelKey: 'settings.externalServices.mapTileUrl',
        fallbackLabel: 'Map tile template',
        descriptionKey: 'settings.externalServices.mapTileUrlDesc',
        fallbackDescription: 'Raster tiles for the photo map and GPX/GeoJSON previews. Supports {z}, {x} and {y}.',
    },
    {
        key: 'mapTileAttribution',
        labelKey: 'settings.externalServices.mapTileAttribution',
        fallbackLabel: 'Map attribution',
        descriptionKey: 'settings.externalServices.mapTileAttributionDesc',
        fallbackDescription: 'Credit line the tile provider requires. HTML is allowed.',
    },
    {
        key: 'soundfontUrl',
        labelKey: 'settings.externalServices.soundfontUrl',
        fallbackLabel: 'Instrument data (WebAudioFont)',
        descriptionKey: 'settings.externalServices.soundfontUrlDesc',
        fallbackDescription: 'Soundfont files for MIDI playback. Without it, MIDI plays on built-in synth voices.',
    },
];

/**
 * What each feature sends off-site (remaining.md 18). Listed
 * next to a per-feature switch so the opt-out sits beside the disclosure.
 * The typed record keeps a new service from shipping without its row.
 */
const DATA_SENT: Record<ExternalServiceId, { fallbackName: string; fallbackSends: string }> = {
    plantuml: {
        fallbackName: 'PlantUML blocks in Markdown',
        fallbackSends: 'The full source text of every PlantUML block, encoded into the image URL requested from the server.',
    },
    drawio: {
        fallbackName: 'draw.io diagrams',
        fallbackSends: 'The complete XML of the diagram being opened, posted into the editor frame; saves come back the same way.',
    },
    mapTiles: {
        fallbackName: 'Maps (photo map, GPX / GeoJSON previews, media info)',
        fallbackSends: 'The GPS coordinates of your photos and tracks — as tile requests to the tile host, and as an embedded openstreetmap.org map in the media info panel.',
    },
    soundfont: {
        fallbackName: 'MIDI playback',
        fallbackSends: 'Nothing from your files. Only the names of the instrument presets a MIDI file uses are requested.',
    },
};

const ExternalServicesSection: React.FC<Props> = ({ value, onChange, padding, isMobile }) => {
    const { t } = useTranslation();
    const parsed = useMemo(() => normalizeExternalServices(value), [value]);

    const update = useCallback(
        (patch: Partial<ExternalServicesConfig>) => {
            onChange(JSON.stringify({ ...parsed, ...patch }));
        },
        [onChange, parsed]
    );

    return (
        <div
            className="glass"
            style={{
                padding,
            }}
        >
            <h3 style={{ fontSize: 'var(--text-4)', fontWeight: 'var(--weight-bold)', marginBottom: 'var(--space-3)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                <Globe size={18} />
                {t('settings.externalServices.title', 'External services')}
            </h3>
            <p style={{ fontSize: 'var(--text-3)', color: 'var(--text-muted)', lineHeight: 'var(--leading-normal)', marginBottom: 'var(--space-6)' }}>
                {t(
                    'settings.externalServices.description',
                    'A few viewers reach hosts outside this system. Turn this off on a closed network: the viewers then say so instead of waiting on a host they cannot reach.'
                )}
            </p>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-5)' }}>
                <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 'var(--weight-semibold)' }}>
                        {t('settings.externalServices.enabled', 'Allow viewers to contact external hosts')}
                    </div>
                    <div style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)' }}>
                        {t(
                            'settings.externalServices.enabledDesc',
                            'Applies to every host below, including ones on your own network.'
                        )}
                    </div>
                </div>
                <label className="switch">
                    <input
                        type="checkbox"
                        checked={parsed.enabled}
                        onChange={(event) => update({ enabled: event.target.checked })}
                    />
                    <span className="slider round" />
                </label>
            </div>

            <section
                aria-labelledby="external-services-data-sent"
                style={{
                    marginTop: 'var(--space-6)',
                    padding: 'var(--space-5) var(--space-6)',
                    borderRadius: 'var(--radius-3)',
                    border: '1px solid var(--warning-border)',
                    background: 'var(--warning-soft)',
                }}
            >
                <h4
                    id="external-services-data-sent"
                    style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-bold)', margin: 0, display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}
                >
                    <ShieldAlert size={16} />
                    {t('settings.externalServices.dataSent.title', 'Features that send data to external services')}
                </h4>
                {/* --text-secondary, not --text-muted: this panel's wash is
                    load-bearing (it is a warning about data leaving the system),
                    so it stays - and muted on it measures 3.97:1 in dark. Body
                    text inside a tinted notice is not muted text. */}
                <p style={{ fontSize: 'var(--text-2)', color: 'var(--text-secondary)', lineHeight: 'var(--leading-normal)', margin: 'var(--space-3) 0 var(--space-2)' }}>
                    {t(
                        'settings.externalServices.dataSent.description',
                        'Each feature below sends part of your files to a host outside this system when it runs. Turn off the ones you do not want; the URL is kept, so turning a feature back on is one switch.'
                    )}
                </p>
                {EXTERNAL_SERVICE_IDS.map((id) => {
                    const urlKey = externalServiceUrlKey(id);
                    const url = parsed[urlKey];
                    const host = url ? externalServiceHost(url) : null;
                    const isDefault = url === DEFAULT_EXTERNAL_SERVICES[urlKey];
                    const name = t(`settings.externalServices.dataSent.features.${id}.name`, DATA_SENT[id].fallbackName);
                    return (
                        <div
                            key={id}
                            style={{ display: 'flex', alignItems: 'flex-start', gap: 'var(--space-5)', padding: 'var(--space-4) 0', borderTop: '1px solid var(--border-color)' }}
                        >
                            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-1)' }}>
                                <div style={{ fontWeight: 'var(--weight-semibold)', fontSize: 'var(--text-3)' }}>{name}</div>
                                <div style={{ fontSize: 'var(--text-2)', color: 'var(--text-secondary)' }}>
                                    {t('settings.externalServices.dataSent.destination', 'Destination')}:{' '}
                                    {host ? (
                                        <code>{host}</code>
                                    ) : (
                                        <em>{t('settings.externalServices.dataSent.noDestination', 'none (URL blank)')}</em>
                                    )}
                                    {host && isDefault ? ` (${t('settings.externalServices.dataSent.defaultDestination', 'default')})` : ''}
                                </div>
                                <div style={{ fontSize: 'var(--text-2)', lineHeight: 'var(--leading-normal)' }}>
                                    {t('settings.externalServices.dataSent.sends', 'What is sent')}:{' '}
                                    {t(`settings.externalServices.dataSent.features.${id}.sends`, DATA_SENT[id].fallbackSends)}
                                </div>
                            </div>
                            <label className="switch" title={name}>
                                <input
                                    type="checkbox"
                                    aria-label={name}
                                    checked={parsed.enabled && parsed.services[id]}
                                    disabled={!parsed.enabled}
                                    onChange={(event) =>
                                        update({ services: { ...parsed.services, [id]: event.target.checked } })
                                    }
                                />
                                <span className="slider round" />
                            </label>
                        </div>
                    );
                })}
            </section>

            <div
                style={{
                    marginTop: 'var(--space-6)',
                    display: 'grid',
                    gridTemplateColumns: isMobile ? '1fr' : 'repeat(auto-fit, minmax(320px, 1fr))',
                    gap: 'var(--space-5)',
                    ...(parsed.enabled ? {} : { opacity: 0.45, pointerEvents: 'none' as const }),
                }}
            >
                {FIELDS.map((field) => (
                    <div key={field.key} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', minWidth: 0 }}>
                        <label style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)' }}>
                            {t(field.labelKey, field.fallbackLabel)}
                        </label>
                        <input
                            type="text"
                            className="glass-input"
                            value={parsed[field.key]}
                            placeholder={DEFAULT_EXTERNAL_SERVICES[field.key]}
                            onChange={(event) => update({ [field.key]: event.target.value })}
                        />
                        <div style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', lineHeight: 'var(--leading-normal)' }}>
                            {t(field.descriptionKey, field.fallbackDescription)}
                        </div>
                    </div>
                ))}
            </div>

            <div style={{ marginTop: 'var(--space-5)', fontSize: 'var(--text-2)', color: 'var(--text-muted)', lineHeight: 'var(--leading-normal)' }}>
                {t(
                    'settings.externalServices.blankNote',
                    'Leave a field blank to turn just that one off. The TSX preview runtime and the UI fonts are served from this system and are unaffected.'
                )}
            </div>
        </div>
    );
};

export default ExternalServicesSection;
