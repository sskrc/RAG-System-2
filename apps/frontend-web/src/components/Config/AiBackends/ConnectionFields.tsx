import React from 'react';
import { useTranslation } from 'react-i18next';
import { KeyRound } from 'lucide-react';
import SelectMenu from '@rag-system/ui-kit/components/SelectMenu';
import type { SelectMenuOption } from '@rag-system/ui-kit/components/SelectMenu';
import GroupPicker from './GroupPicker';
import RowField from './RowField';
import type { RowEditorProps } from './rowEditor';
import styles from './ConnectionFields.module.css';

/** How a row's key travels, where it is not `Authorization: Bearer` with nothing in its place when empty. */
const KEY_HINTS: Record<string, string> = {
    openai: 'settings.aiBackends.apiKey.hintOpenAi',
    anthropic: 'settings.aiBackends.apiKey.hintAnthropic',
};

/**
 * Where the row runs: service, group, url, key. The service list comes from
 * the kinds table, with what each one does as its second line. The fields go
 * into the block's grid (RowBlock), so this draws no box of its own. Every
 * row has a key, whatever its service: the one the server at its URL asks
 * for, sent there only (ai-backend-api-keys-2026-10-28.md).
 */
const ConnectionFields: React.FC<RowEditorProps & {
    serviceOptions: SelectMenuOption[];
    groups: { name: string; members: number[] }[];
    describeGroup: (name: string) => string;
    onServiceChange: (service: string) => void;
}> = ({ row, kind, disabled, idPrefix, onPatch, serviceOptions, groups, describeGroup, onServiceChange }) => {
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
            <RowField wide label={t('settings.aiBackends.fields.url')} htmlFor={id('url')}>
                <input id={id('url')} type="text" className="glass-input" disabled={disabled}
                    value={row.url} placeholder={kind?.url_example}
                    onChange={(e) => onPatch({ url: e.target.value })} />
            </RowField>
            <RowField wide label={<span className={styles.keyLabel}><KeyRound size={12} aria-hidden="true" /> {t('settings.aiBackends.fields.apiKey')}</span>}
                htmlFor={id('key')} hint={t(KEY_HINTS[kind?.service ?? ''] ?? 'settings.aiBackends.apiKey.hint')}>
                <input id={id('key')} type="password" autoComplete="off" className="glass-input" disabled={disabled}
                    value={row.api_key || ''}
                    // The setup page sends a configured key as '' (it keeps it when left blank).
                    placeholder={row.api_key === '' ? t('setup.fields.secretConfigured') : t('settings.aiBackends.apiKey.placeholder')}
                    onChange={(e) => onPatch(e.target.value ? { api_key: e.target.value } : {}, e.target.value ? [] : ['api_key'])} />
            </RowField>
        </>
    );
};

export default ConnectionFields;
