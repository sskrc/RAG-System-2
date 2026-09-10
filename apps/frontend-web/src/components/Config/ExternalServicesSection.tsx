import React, { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Globe } from 'lucide-react';
import {
    DEFAULT_EXTERNAL_SERVICES,
    normalizeExternalServices,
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
                borderRadius: '20px',
                border: '1px solid var(--border-color)',
                background: 'var(--surface-color)',
            }}
        >
            <h3 style={{ fontSize: '16px', fontWeight: 700, marginBottom: '6px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Globe size={18} />
                {t('settings.externalServices.title', 'External services')}
            </h3>
            <p style={{ fontSize: '13px', color: 'var(--text-muted)', lineHeight: 1.6, marginBottom: '16px' }}>
                {t(
                    'settings.externalServices.description',
                    'A few viewers reach hosts outside this system. Turn this off on a closed network: the viewers then say so instead of waiting on a host they cannot reach.'
                )}
            </p>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
                <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 600 }}>
                        {t('settings.externalServices.enabled', 'Allow viewers to contact external hosts')}
                    </div>
                    <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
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

            <div
                style={{
                    marginTop: '18px',
                    display: 'grid',
                    gridTemplateColumns: isMobile ? '1fr' : 'repeat(auto-fit, minmax(320px, 1fr))',
                    gap: '14px',
                    ...(parsed.enabled ? {} : { opacity: 0.45, pointerEvents: 'none' as const }),
                }}
            >
                {FIELDS.map((field) => (
                    <div key={field.key} style={{ display: 'flex', flexDirection: 'column', gap: '6px', minWidth: 0 }}>
                        <label style={{ fontSize: '12px', fontWeight: 600 }}>
                            {t(field.labelKey, field.fallbackLabel)}
                        </label>
                        <input
                            type="text"
                            className="glass-input"
                            value={parsed[field.key]}
                            placeholder={DEFAULT_EXTERNAL_SERVICES[field.key]}
                            onChange={(event) => update({ [field.key]: event.target.value })}
                        />
                        <div style={{ fontSize: '11px', color: 'var(--text-muted)', lineHeight: 1.5 }}>
                            {t(field.descriptionKey, field.fallbackDescription)}
                        </div>
                    </div>
                ))}
            </div>

            <div style={{ marginTop: '14px', fontSize: '11px', color: 'var(--text-muted)', lineHeight: 1.6 }}>
                {t(
                    'settings.externalServices.blankNote',
                    'Leave a field blank to turn just that one off. The TSX preview runtime and the UI fonts are served from this system and are unaffected.'
                )}
            </div>
        </div>
    );
};

export default ExternalServicesSection;
