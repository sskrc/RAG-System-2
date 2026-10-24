import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import RowField from './RowField';
import { hasField } from './kinds';
import { parseModelIds } from './modelIds';
import type { RowField as Field } from './kinds';
import type { RowEditorProps } from './rowEditor';
import styles from './LimitFields.module.css';

type NumberField = Extract<Field, 'max_images' | 'max_image_side' | 'max_duration'>;

/**
 * The numbers a generator row is limited by. `empty` is what the backend uses
 * when the field is left out (`DEFAULT_MAX_*` in `core/src/config.rs`), shown
 * as the placeholder; the backend clamps what is typed, so `min` only keeps
 * the field from holding nonsense.
 */
const NUMBER_FIELDS: { field: NumberField; key: string; min: number; empty: number }[] = [
    { field: 'max_images', key: 'maxImages', min: 1, empty: 4 },
    { field: 'max_image_side', key: 'maxImageSide', min: 64, empty: 1024 },
    { field: 'max_duration', key: 'maxDuration', min: 1, empty: 120 },
];

/**
 * The models of a separation engine users may ask for, as ids in one line.
 * Left empty, the row serves the engine's first-listed model only (the
 * backend's rule, `AiEndpoint::permitted_models`). The line is kept as typed
 * while it is edited, so a comma just typed is not taken back.
 */
const AllowedModelsField: React.FC<RowEditorProps> = ({ row, disabled, idPrefix, onPatch }) => {
    const { t } = useTranslation();
    const saved = row.allowed_models?.join(', ') ?? '';
    const [draft, setDraft] = useState(saved);
    // The row changed under us (a reload, another row's card): follow it.
    const [seen, setSeen] = useState(saved);
    if (seen !== saved) {
        setSeen(saved);
        if (parseModelIds(draft).join(', ') !== saved) setDraft(saved);
    }
    return (
        <RowField wide label={t('settings.aiBackends.fields.allowedModels')} htmlFor={`${idPrefix}-allowed-models`} hint={t('settings.aiBackends.limits.allowedModels')}>
            <input id={`${idPrefix}-allowed-models`} type="text" className="glass-input" disabled={disabled}
                value={draft} placeholder={t('settings.aiBackends.limits.allowedModelsPlaceholder')}
                onChange={(e) => {
                    setDraft(e.target.value);
                    const ids = parseModelIds(e.target.value);
                    onPatch(ids.length ? { allowed_models: ids } : {}, ids.length ? [] : ['allowed_models']);
                }} />
        </RowField>
    );
};

const LimitFields: React.FC<RowEditorProps> = (props) => {
    const { row, kind, disabled, idPrefix, onPatch } = props;
    const { t } = useTranslation();
    const id = (name: string) => `${idPrefix}-${name}`;
    return (
        <div className={styles.grid}>
            {NUMBER_FIELDS.filter(({ field }) => hasField(kind, field)).map(({ field, key, min, empty }) => (
                <RowField key={field} label={t(`settings.aiBackends.fields.${key}`)} htmlFor={id(key)} hint={t(`settings.aiBackends.limits.${key}`)}>
                    <input id={id(key)} type="number" min={min} step={1} className="glass-input" disabled={disabled}
                        value={row[field] ?? ''} placeholder={String(empty)}
                        onChange={(e) => {
                            const n = Number.parseInt(e.target.value, 10);
                            const ok = Number.isFinite(n) && n >= min;
                            onPatch(ok ? { [field]: n } : {}, ok ? [] : [field]);
                        }} />
                </RowField>
            ))}
            {hasField(kind, 'license_note') && (
                <RowField wide label={t('settings.aiBackends.fields.licenseNote')} htmlFor={id('license')} hint={t('settings.aiBackends.limits.licenseNote')}>
                    <input id={id('license')} type="text" className="glass-input" disabled={disabled}
                        value={row.license_note ?? ''} placeholder={t('settings.aiBackends.limits.licensePlaceholder')}
                        onChange={(e) => onPatch(e.target.value ? { license_note: e.target.value } : {}, e.target.value ? [] : ['license_note'])} />
                </RowField>
            )}
            {hasField(kind, 'allowed_models') && <AllowedModelsField {...props} />}
        </div>
    );
};

export default LimitFields;
