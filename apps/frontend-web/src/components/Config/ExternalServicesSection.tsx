import React, { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { Globe, ShieldAlert } from 'lucide-react';
import {
    DEFAULT_EXTERNAL_SERVICES,
    EXTERNAL_SERVICE_IDS,
    type ExternalServiceId,
    type ExternalServicesConfig,
} from '../../config';
import styles from './ExternalServicesSection.module.css';

/**
 * Administrator controls for the third-party hosts the viewers may contact.
 *
 * Kept as its own section (and its own file) because the setting is one
 * object of several fields, which does not fit the `handleChange`-by-name
 * pattern the rest of `UnifiedConfigForm` uses.
 */

interface Props {
    /** The `external_services` setting, as typed (trimmed when saved). */
    value: ExternalServicesConfig;
    onChange: (next: ExternalServicesConfig) => void;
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

/**
 * One card per service: its name and switch, what it sends, and the fields
 * that say where it goes, so a service is read and set in one place. The
 * typed record keeps a new service from shipping without its card. A
 * `.torrent` has no field: the file names its trackers.
 */
const SERVICES: Record<ExternalServiceId, { fallbackName: string; fallbackSends: string; fields: UrlField[] }> = {
    drawio: {
        fallbackName: 'draw.io diagrams',
        fallbackSends: 'The complete XML of the diagram being opened, posted into the editor frame; saves come back the same way.',
        fields: [{
            key: 'drawioUrl',
            labelKey: 'settings.externalServices.drawioUrl',
            fallbackLabel: 'Embed editor URL',
            descriptionKey: 'settings.externalServices.drawioUrlDesc',
            fallbackDescription: 'Point this at a self-hosted draw.io to keep editing offline.',
        }],
    },
    plantuml: {
        fallbackName: 'PlantUML blocks in Markdown',
        fallbackSends: 'The full source text of every PlantUML block, encoded into the image URL requested from the server.',
        fields: [{
            key: 'plantumlUrl',
            labelKey: 'settings.externalServices.plantumlUrl',
            fallbackLabel: 'PlantUML server URL',
            descriptionKey: 'settings.externalServices.plantumlUrlDesc',
            fallbackDescription: 'The encoded diagram is appended to this URL.',
        }],
    },
    mapTiles: {
        fallbackName: 'Maps (photo map, GPX / GeoJSON previews, media info)',
        fallbackSends: 'The GPS coordinates of your photos and tracks — as tile requests to the tile host, and as an embedded openstreetmap.org map in the media info panel.',
        fields: [
            {
                key: 'mapTileUrl',
                labelKey: 'settings.externalServices.mapTileUrl',
                fallbackLabel: 'Tile URL template',
                descriptionKey: 'settings.externalServices.mapTileUrlDesc',
                fallbackDescription: 'Raster tiles. Supports {z}, {x} and {y}.',
            },
            {
                key: 'mapTileAttribution',
                labelKey: 'settings.externalServices.mapTileAttribution',
                fallbackLabel: 'Attribution',
                descriptionKey: 'settings.externalServices.mapTileAttributionDesc',
                fallbackDescription: 'Credit line the tile provider requires. HTML is allowed.',
            },
        ],
    },
    soundfont: {
        fallbackName: 'MIDI playback',
        fallbackSends: 'Nothing from your files. Only the names of the instrument presets a MIDI file uses are requested.',
        fields: [{
            key: 'soundfontUrl',
            labelKey: 'settings.externalServices.soundfontUrl',
            fallbackLabel: 'Instrument data URL (WebAudioFont)',
            descriptionKey: 'settings.externalServices.soundfontUrlDesc',
            fallbackDescription: 'Without it, MIDI plays on built-in synth voices.',
        }],
    },
    geocoding: {
        fallbackName: 'Photo place names (reverse geocoding)',
        fallbackSends: "The GPS coordinates of everyone's photos, rounded to five decimals, sent by the server.",
        fields: [{
            key: 'geocodingUrl',
            labelKey: 'settings.externalServices.geocodingUrl',
            fallbackLabel: 'Nominatim reverse URL',
            descriptionKey: 'settings.externalServices.geocodingUrlDesc',
            fallbackDescription: 'The server connects to it, not the browser. A self-hosted Nominatim works too.',
        }],
    },
    torrent: {
        fallbackName: 'Downloading a .torrent',
        fallbackSends: "The reader's IP address and the file's info hash, to the trackers and peers the .torrent names. Only after the reader presses start; opening the file does not connect.",
        fields: [],
    },
};

const ExternalServicesSection: React.FC<Props> = ({ value: parsed, onChange }) => {
    const { t } = useTranslation();

    const update = useCallback(
        (patch: Partial<ExternalServicesConfig>) => {
            onChange({ ...parsed, ...patch });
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

            {/* --text-secondary, not --text-muted: this panel's wash is
                load-bearing (it is a warning about data leaving the system),
                so it stays - and muted on it measures 3.97:1 in dark. Body
                text inside a tinted notice is not muted text. */}
            <div className={styles.dataSentPanel} role="note">
                <ShieldAlert size={16} aria-hidden="true" className={styles.dataSentIcon} />
                <p className={styles.dataSentDescription}>
                    {t('settings.externalServices.dataSent.description')}
                </p>
            </div>

            <div className={`${styles.services} ${parsed.enabled ? '' : styles.servicesOff}`}>
                {EXTERNAL_SERVICE_IDS.map((id) => {
                    const service = SERVICES[id];
                    const name = t(`settings.externalServices.dataSent.features.${id}.name`, service.fallbackName);
                    const on = parsed.enabled && parsed.services[id];
                    const nameId = `external-service-${id}`;
                    return (
                        <section key={id} className={styles.service} aria-labelledby={nameId}>
                            <div className={styles.serviceHead}>
                                <h4 id={nameId} className={styles.serviceName}>{name}</h4>
                                <label className="switch" title={name}>
                                    <input
                                        type="checkbox"
                                        aria-label={name}
                                        checked={on}
                                        disabled={!parsed.enabled}
                                        onChange={(event) =>
                                            update({ services: { ...parsed.services, [id]: event.target.checked } })
                                        }
                                    />
                                    <span className="slider round" />
                                </label>
                            </div>
                            <div className={styles.serviceSends}>
                                <span className={styles.serviceTerm}>{t('settings.externalServices.dataSent.sends')}</span>
                                {t(`settings.externalServices.dataSent.features.${id}.sends`, service.fallbackSends)}
                            </div>
                            {service.fields.length === 0 && (
                                <div className={styles.serviceSends}>
                                    <span className={styles.serviceTerm}>{t('settings.externalServices.dataSent.destination')}</span>
                                    {t('settings.externalServices.dataSent.fileDestination')}
                                </div>
                            )}
                            {service.fields.map((field) => {
                                const fieldId = `external-service-${field.key}`;
                                return (
                                    <div key={field.key} className={`${styles.urlField} ${on ? '' : styles.urlFieldOff}`}>
                                        <label className={styles.urlLabel} htmlFor={fieldId}>
                                            {t(field.labelKey, field.fallbackLabel)}
                                        </label>
                                        <input
                                            id={fieldId}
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
                                );
                            })}
                        </section>
                    );
                })}
            </div>

            <div className={styles.blankNote}>
                {t('settings.externalServices.blankNote')}
            </div>
        </div>
    );
};

export default ExternalServicesSection;
