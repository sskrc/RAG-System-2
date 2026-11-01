import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import SelectMenu, { type SelectMenuOption } from '@rag-system/ui-kit/components/SelectMenu';
import type { AdvancedCapabilities, AdvancedConversion, ContainerOption, StreamPlan } from '../../../types/conversionAdvanced.generated';
import type { RichStream } from '../richMetadata';
import { encodersOf, encodes, parseOptionalNumber, streamKindsFor, tracksOf, withTrack, type StreamKindKey } from './advancedConversion';
import styles from './ConversionAdvancedFields.module.css';

interface ConversionAdvancedFieldsProps {
    capabilities: AdvancedCapabilities;
    mediaType: string;
    settings: AdvancedConversion;
    containers: ContainerOption[];
    container: ContainerOption | undefined;
    onChange: (patch: Partial<AdvancedConversion>) => void;
    /** The source's streams, when one file is converted and described. */
    streams?: RichStream[];
}

type PlanMode = StreamPlan['mode'];

/** A number field: empty is "as the source / ffmpeg's default". */
const NumberField: React.FC<{
    label: string;
    value: number | undefined;
    min: number;
    max?: number;
    step?: number;
    placeholder: string;
    disabled?: boolean;
    onChange: (value: number | undefined) => void;
}> = ({ label, value, min, max, step, placeholder, disabled, onChange }) => {
    const id = useId();
    return (
        <div className={styles.numberField}>
            <label htmlFor={id} className="ui-field-label ui-field-label--sub">{label}</label>
            <input
                id={id}
                type="number"
                min={min}
                max={max}
                step={step ?? 1}
                value={value ?? ''}
                placeholder={placeholder}
                disabled={disabled}
                onChange={(event) => onChange(parseOptionalNumber(event.target.value))}
                className="glass-input"
            />
        </div>
    );
};

/** An on/off switch with its label. */
const SwitchField: React.FC<{ label: string; checked: boolean; onChange: (checked: boolean) => void }> = ({ label, checked, onChange }) => {
    const id = useId();
    return (
        <div className={styles.switchRow}>
            <label htmlFor={id} className={styles.switchLabel}>{label}</label>
            <label className="switch">
                <input id={id} type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
                <span className="slider round"></span>
            </label>
        </div>
    );
};

/**
 * The conversion dialog's advanced mode (ffmpeg-advanced-conversion-mode-2026-10-23.md):
 * the container, each kind of stream kept, copied, dropped or encoded with a
 * named encoder, the sizes and rates, the tracks, the cut and the metadata.
 * Everything offered is the server's (`AdvancedCapabilities`), which checks
 * it all again and asks ffmpeg whether the combination works.
 */
const ConversionAdvancedFields: React.FC<ConversionAdvancedFieldsProps> = ({
    capabilities,
    mediaType,
    settings,
    containers,
    container,
    onChange,
    streams,
}) => {
    const { t } = useTranslation();
    const containerId = useId();
    const limits = capabilities.limits;
    const kinds = container ? streamKindsFor(container, mediaType) : [];
    const sourceDefault = t('conversion.advanced.sourceDefault');

    const containerOptions: SelectMenuOption[] = containers.map((option) => ({
        value: option.id,
        label: option.label,
        meta: `.${option.id}`,
    }));

    const modeOptions = (kind: StreamKindKey): SelectMenuOption<PlanMode>[] => [
        { value: 'keep', label: t('conversion.advanced.modes.keep'), meta: t('conversion.advanced.modes.keepMeta') },
        { value: 'encode', label: t('conversion.advanced.modes.encode'), disabled: encodersOf(capabilities, kind).length === 0 },
        { value: 'copy', label: t('conversion.advanced.modes.copy'), meta: t('conversion.advanced.modes.copyMeta') },
        { value: 'drop', label: t('conversion.advanced.modes.drop') },
    ];

    const setPlan = (kind: StreamKindKey, plan: StreamPlan) => {
        const patch: Partial<AdvancedConversion> = {};
        patch[kind] = plan;
        onChange(patch);
    };

    const setMode = (kind: StreamKindKey, mode: PlanMode) => {
        if (mode === 'encode') {
            const current = settings[kind];
            const encoder = current.mode === 'encode' ? current.encoder : encodersOf(capabilities, kind)[0]?.name;
            if (encoder) setPlan(kind, { mode: 'encode', encoder });
            return;
        }
        setPlan(kind, { mode });
    };

    const kindLabel = (kind: StreamKindKey) => t(`conversion.advanced.kinds.${kind}`);
    const tracks = tracksOf(streams);
    const videoAsked = kinds.includes('video') && !container?.video_encoder && encodes(settings.video);
    const audioAsked = kinds.includes('audio') && encodes(settings.audio);
    const moving = container ? !container.still : true;

    return (
        <div className={styles.fields}>
            <div className={styles.field}>
                <label htmlFor={containerId} className="ui-field-label">{t('conversion.advanced.container')}</label>
                <SelectMenu
                    id={containerId}
                    value={settings.container}
                    options={containerOptions}
                    onChange={(id) => onChange({ container: id })}
                    placeholder={t('conversion.advanced.noContainer')}
                />
            </div>

            {kinds.map((kind) => {
                const plan = settings[kind];
                const fixed = kind === 'video' ? container?.video_encoder : undefined;
                return (
                    <div key={kind} className={styles.streamRow}>
                        <span className="ui-field-label ui-field-label--sub">{kindLabel(kind)}</span>
                        {fixed ? (
                            <p className={styles.note}>{t('conversion.advanced.fixedEncoder', { encoder: fixed })}</p>
                        ) : (
                            <div className={styles.streamControls}>
                                <SelectMenu
                                    compact
                                    value={plan.mode}
                                    options={modeOptions(kind)}
                                    onChange={(mode) => setMode(kind, mode)}
                                    ariaLabel={t('conversion.advanced.modeOf', { kind: kindLabel(kind) })}
                                />
                                {plan.mode === 'encode' && (
                                    <SelectMenu
                                        compact
                                        value={plan.encoder}
                                        options={encodersOf(capabilities, kind).map((encoder) => ({
                                            value: encoder.name,
                                            label: encoder.name,
                                            meta: encoder.hardware
                                                ? t('conversion.advanced.hardwareEncoder', { description: encoder.description })
                                                : encoder.description,
                                        }))}
                                        onChange={(encoder) => setPlan(kind, { mode: 'encode', encoder })}
                                        ariaLabel={t('conversion.advanced.encoderOf', { kind: kindLabel(kind) })}
                                    />
                                )}
                            </div>
                        )}
                    </div>
                );
            })}

            {kinds.includes('video') && encodes(settings.video) && (
                <fieldset className={styles.group}>
                    <legend className="ui-field-label">{t('conversion.advanced.videoSettings')}</legend>
                    <div className={styles.grid}>
                        {videoAsked && (
                            <>
                                <NumberField
                                    label={t('conversion.advanced.crf')}
                                    value={settings.crf}
                                    min={0}
                                    max={limits.max_crf}
                                    placeholder={sourceDefault}
                                    disabled={settings.video_bitrate_kbps !== undefined}
                                    onChange={(crf) => onChange({ crf })}
                                />
                                <NumberField
                                    label={t('conversion.advanced.videoBitrate')}
                                    value={settings.video_bitrate_kbps}
                                    min={1}
                                    max={limits.max_video_bitrate_kbps}
                                    placeholder={sourceDefault}
                                    disabled={settings.crf !== undefined}
                                    onChange={(video_bitrate_kbps) => onChange({ video_bitrate_kbps })}
                                />
                            </>
                        )}
                        <NumberField
                            label={t('conversion.advanced.width')}
                            value={settings.width}
                            min={limits.min_dimension}
                            max={limits.max_dimension}
                            placeholder={sourceDefault}
                            onChange={(width) => onChange({ width })}
                        />
                        <NumberField
                            label={t('conversion.advanced.height')}
                            value={settings.height}
                            min={limits.min_dimension}
                            max={limits.max_dimension}
                            placeholder={sourceDefault}
                            onChange={(height) => onChange({ height })}
                        />
                        {moving && (
                            <NumberField
                                label={t('conversion.advanced.fps')}
                                value={settings.fps}
                                min={1}
                                max={limits.max_fps}
                                step={0.001}
                                placeholder={sourceDefault}
                                onChange={(fps) => onChange({ fps })}
                            />
                        )}
                    </div>
                    <p className={styles.note}>{t('conversion.advanced.sizeNote')}</p>
                </fieldset>
            )}

            {audioAsked && (
                <fieldset className={styles.group}>
                    <legend className="ui-field-label">{t('conversion.advanced.audioSettings')}</legend>
                    <div className={styles.grid}>
                        <NumberField
                            label={t('conversion.advanced.audioBitrate')}
                            value={settings.audio_bitrate_kbps}
                            min={limits.min_audio_bitrate_kbps}
                            max={limits.max_audio_bitrate_kbps}
                            placeholder={sourceDefault}
                            onChange={(audio_bitrate_kbps) => onChange({ audio_bitrate_kbps })}
                        />
                        <div className={styles.numberField}>
                            <span className="ui-field-label ui-field-label--sub">{t('conversion.advanced.sampleRate')}</span>
                            <SelectMenu
                                compact
                                value={settings.sample_rate === undefined ? 'source' : String(settings.sample_rate)}
                                options={[
                                    { value: 'source', label: sourceDefault },
                                    ...limits.sample_rates.map((rate) => ({ value: String(rate), label: `${rate} Hz` })),
                                ]}
                                onChange={(rate) => onChange({ sample_rate: rate === 'source' ? undefined : Number(rate) })}
                                ariaLabel={t('conversion.advanced.sampleRate')}
                            />
                        </div>
                        <NumberField
                            label={t('conversion.advanced.channels')}
                            value={settings.channels}
                            min={1}
                            max={limits.max_channels}
                            placeholder={sourceDefault}
                            onChange={(channels) => onChange({ channels })}
                        />
                    </div>
                </fieldset>
            )}

            {moving && (
                <fieldset className={styles.group}>
                    <legend className="ui-field-label">{t('conversion.advanced.tracks')}</legend>
                    <SwitchField
                        label={t('conversion.advanced.allTracks')}
                        checked={settings.all_tracks}
                        onChange={(all_tracks) => onChange({ all_tracks })}
                    />
                    {tracks.length > 0 && (
                        <ul className={styles.trackList}>
                            {tracks.map((track) => {
                                const dropped = !kinds.includes(track.kind) || settings[track.kind].mode === 'drop';
                                const included = !dropped && !settings.exclude_streams.includes(track.index);
                                return (
                                    <li key={track.index}>
                                        <label className={styles.track}>
                                            <input
                                                type="checkbox"
                                                checked={included}
                                                disabled={dropped}
                                                onChange={(event) =>
                                                    onChange({ exclude_streams: withTrack(settings.exclude_streams, track.index, event.target.checked) })
                                                }
                                            />
                                            <span>
                                                {t('conversion.advanced.track', {
                                                    index: track.index,
                                                    kind: kindLabel(track.kind),
                                                    codec: track.codec,
                                                })}
                                                {track.language && <span className={styles.trackLanguage}> {track.language}</span>}
                                            </span>
                                        </label>
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                </fieldset>
            )}

            {moving && (
                <fieldset className={styles.group}>
                    <legend className="ui-field-label">{t('conversion.advanced.cut')}</legend>
                    <div className={styles.grid}>
                        <NumberField
                            label={t('conversion.advanced.start')}
                            value={settings.start_seconds}
                            min={0}
                            step={0.1}
                            placeholder="0"
                            onChange={(start_seconds) => onChange({ start_seconds })}
                        />
                        <NumberField
                            label={t('conversion.advanced.end')}
                            value={settings.end_seconds}
                            min={0}
                            step={0.1}
                            placeholder={t('conversion.advanced.toTheEnd')}
                            onChange={(end_seconds) => onChange({ end_seconds })}
                        />
                    </div>
                </fieldset>
            )}

            <SwitchField
                label={t('conversion.advanced.dropMetadata')}
                checked={settings.drop_metadata}
                onChange={(drop_metadata) => onChange({ drop_metadata })}
            />
        </div>
    );
};

export default ConversionAdvancedFields;
