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
import styles from './ExternalServicesSection.module.css';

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
}

type UrlField = {
    key: Extract<
        keyof ExternalServicesConfig,
        'drawioUrl' | 'plantumlUrl' | 'mapTileUrl' | 'soundfontUrl' | 'mapTileAttribution' | 'geocodingUrl'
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
    {
        key: 'geocodingUrl',
        labelKey: 'settings.externalServices.geocodingUrl',
        fallbackLabel: 'Reverse geocoder (Nominatim reverse)',
        descriptionKey: 'settings.externalServices.geocodingUrlDesc',
        fallbackDescription: 'Turns photo GPS coordinates into place names and addresses. The server connects to it, not the browser.',
    },
];

/**
 * What each feature sends off-site. Listed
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
    geocoding: {
        fallbackName: 'Photo place names (reverse geocoding)',
        fallbackSends: "The GPS coordinates of everyone's photos, rounded to five decimals, sent by the server.",
    },
    torrent: {
        fallbackName: 'Downloading a .torrent',
        fallbackSends: "The reader's IP address and the file's info hash, to the trackers and peers the .torrent names. Only after the reader presses start; opening the file does not connect.",
    },
};

const ExternalServicesSection: React.FC<Props> = ({ value, onChange }) => {
    const { t } = useTranslation();
    const parsed = useMemo(() => normalizeExternalServices(value, { trim: false }), [value]);

    const update = useCallback(
        (patch: Partial<ExternalServicesConfig>) => {
            onChange(JSON.stringify({ ...parsed, ...patch }));
        },
        [onChange, parsed]
    );

    return (
        <div className="glass config-card">
            <h3 className={styles.sectionTitle}>
                <Globe size={18} />
                {t('settings.externalServices.title')}
            </h3>
            <p className={styles.sectionDescription}>
                {t('settings.externalServices.description')}
            </p>

            <div className={styles.enabledRow}>
                <div className={styles.enabledText}>
                    <div className={styles.enabledLabel}>
                        {t('settings.externalServices.enabled')}
                    </div>
                    <div className={styles.enabledHint}>
                        {t('settings.externalServices.enabledDesc')}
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
                className={styles.dataSentPanel}
            >
                <h4
                    id="external-services-data-sent"
                    className={styles.dataSentTitle}
                >
                    <ShieldAlert size={16} />
                    {t('settings.externalServices.dataSent.title')}
                </h4>
                {/* --text-secondary, not --text-muted: this panel's wash is
                    load-bearing (it is a warning about data leaving the system),
                    so it stays - and muted on it measures 3.97:1 in dark. Body
                    text inside a tinted notice is not muted text. */}
                <p className={styles.dataSentDescription}>
                    {t('settings.externalServices.dataSent.description')}
                </p>
                {EXTERNAL_SERVICE_IDS.map((id) => {
                    const urlKey = externalServiceUrlKey(id);
                    const url = urlKey ? parsed[urlKey] : '';
                    const host = url ? externalServiceHost(url) : null;
                    const isDefault = urlKey !== null && url === DEFAULT_EXTERNAL_SERVICES[urlKey];
                    const name = t(`settings.externalServices.dataSent.features.${id}.name`, DATA_SENT[id].fallbackName);
                    return (
                        <div
                            key={id}
                            className={styles.featureRow}
                        >
                            <div className={styles.featureInfo}>
                                <div className={styles.featureName}>{name}</div>
                                <div className={styles.featureDestination}>
                                    {t('settings.externalServices.dataSent.destination')}:{' '}
                                    {host ? (
                                        <code>{host}</code>
                                    ) : urlKey === null ? (
                                        <em>{t('settings.externalServices.dataSent.fileDestination')}</em>
                                    ) : (
                                        <em>{t('settings.externalServices.dataSent.noDestination')}</em>
                                    )}
                                    {host && isDefault ? ` (${t('settings.externalServices.dataSent.defaultDestination')})` : ''}
                                </div>
                                <div className={styles.featureSends}>
                                    {t('settings.externalServices.dataSent.sends')}:{' '}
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

            <div className="config-services-grid"
                style={{
                    marginTop: 'var(--space-6)',
                    display: 'grid',
                    gap: 'var(--space-5)',
                    ...(parsed.enabled ? {} : { opacity: 0.45, pointerEvents: 'none' as const }),
                }}
            >
                {FIELDS.map((field) => (
                    <div key={field.key} className={styles.urlField}>
                        <label className={styles.urlLabel}>
                            {t(field.labelKey, field.fallbackLabel)}
                        </label>
                        <input
                            type="text"
                            className="glass-input"
                            value={parsed[field.key]}
                            placeholder={DEFAULT_EXTERNAL_SERVICES[field.key]}
                            onChange={(event) => update({ [field.key]: event.target.value })}
                        />
                        <div className={styles.urlHint}>
                            {t(field.descriptionKey, field.fallbackDescription)}
                        </div>
                    </div>
                ))}
            </div>

            <div className={styles.blankNote}>
                {t('settings.externalServices.blankNote')}
            </div>
        </div>
    );
};

export default ExternalServicesSection;
