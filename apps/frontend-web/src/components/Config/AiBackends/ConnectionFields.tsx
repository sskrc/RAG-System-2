import React from 'react';
import { useTranslation } from 'react-i18next';
import { KeyRound, TriangleAlert } from 'lucide-react';
import SelectMenu from '../../common/SelectMenu';
import type { SelectMenuOption } from '../../common/SelectMenu';
import GroupPicker from './GroupPicker';
import RowField from './RowField';
import type { RowEditorProps } from './rowEditor';
import styles from './ConnectionFields.module.css';

/**
 * Where the row runs: service, group, url, key. The service list comes from
 * the kinds table, with what each one does as its second line. The fields go
 * into the block's grid (RowBlock), so this draws no box of its own.
 */
/** The families whose calls carry the AI's internal token (`Clients::ai`): every one but the LLMs, which carry the row's own key. */
const INTERNAL_TOKEN_FAMILIES = ['ai-worker', 'whisper', 'tts', 'separation', 'image-gen', 'music-gen'];

const ConnectionFields: React.FC<RowEditorProps & {
    serviceOptions: SelectMenuOption[];
    groups: { name: string; members: number[] }[];
    describeGroup: (name: string) => string;
    onServiceChange: (service: string) => void;
}> = ({ row, kind, status, disabled, idPrefix, onPatch, serviceOptions, groups, describeGroup, onServiceChange }) => {
    const { t } = useTranslation();
    const id = (field: string) => `${idPrefix}-${field}`;
    return (
        <>
            <RowField label={t('settings.aiBackends.fields.service')} htmlFor={id('service')}>
                <SelectMenu id={id('service')} value={row.service} options={serviceOptions} disabled={disabled} onChange={onServiceChange} />
            </RowField>
            <RowField label={t('settings.aiBackends.fields.group')} htmlFor={id('group')} hint={t('settings.aiBackends.group.hint')}>
                <GroupPicker id={id('group')} value={row.group} groups={groups} describe={describeGroup} disabled={disabled}
                    onChange={(group) => onPatch({ group })} />
            </RowField>
            <RowField wide label={t('settings.aiBackends.fields.url')} htmlFor={id('url')} hint={t(`settings.aiBackends.url.hint.${kind?.family === 'llm' ? kind.service : 'service'}`)}>
                <input id={id('url')} type="text" className="glass-input" disabled={disabled}
                    value={row.url} placeholder={kind?.url_example}
                    onChange={(e) => onPatch({ url: e.target.value })} />
            </RowField>
            {kind && INTERNAL_TOKEN_FAMILIES.includes(kind.family) && status?.reach === 'hosted_api' && (
                <div className={styles.publicUrl} role="note">
                    <TriangleAlert size={14} aria-hidden="true" />
                    {t('settings.aiBackends.url.publicWarning')}
                </div>
            )}
            {kind?.takes_key && (
                <RowField wide label={<span className={styles.keyLabel}><KeyRound size={12} aria-hidden="true" /> {t('settings.aiBackends.fields.apiKey')}</span>}
                    htmlFor={id('key')} hint={t('settings.aiBackends.apiKey.hint')}>
                    <input id={id('key')} type="password" autoComplete="off" className="glass-input" disabled={disabled}
                        value={row.api_key || ''}
                        // The setup page sends a configured key as '' (it keeps it when left blank).
                        placeholder={row.api_key === '' ? t('setup.fields.secretConfigured') : t('settings.aiBackends.apiKey.placeholder')}
                        onChange={(e) => onPatch(e.target.value ? { api_key: e.target.value } : {}, e.target.value ? [] : ['api_key'])} />
                </RowField>
            )}
        </>
    );
};

export default ConnectionFields;
