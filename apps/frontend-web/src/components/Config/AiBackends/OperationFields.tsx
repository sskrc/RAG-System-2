import React from 'react';
import { useTranslation } from 'react-i18next';
import SelectMenu from '@rag-system/ui-kit/components/SelectMenu';
import BenchmarkField from './BenchmarkField';
import RowField from './RowField';
import { hasField } from './kinds';
import { triOptions, triState } from './rowEditor';
import type { RowEditorProps } from './rowEditor';

/**
 * How the row is used once it answers: how many requests go to it at once,
 * whether a read waits for the user (SR-25), and whether it is measured (X).
 * Every row has the last one; the others are a model row's.
 */
const OperationFields: React.FC<RowEditorProps> = (props) => {
    const { row, kind, disabled, idPrefix, onPatch } = props;
    const { t } = useTranslation();
    const id = (field: string) => `${idPrefix}-${field}`;
    return (
        <>
            {hasField(kind, 'max_parallel') && (
                <RowField label={t('settings.aiBackends.fields.maxParallel')} htmlFor={id('parallel')} hint={t('settings.aiBackends.maxParallel.hint')}>
                    <input id={id('parallel')} type="number" min={1} max={16} step={1} className="glass-input" disabled={disabled}
                        value={row.max_parallel ?? 1}
                        onChange={(e) => {
                            const n = Number.parseInt(e.target.value, 10);
                            onPatch(Number.isFinite(n) && n > 1 ? { max_parallel: Math.min(n, 16) } : {}, Number.isFinite(n) && n > 1 ? [] : ['max_parallel']);
                        }} />
                </RowField>
            )}
            {hasField(kind, 'confirm_reads') && (
                <RowField label={t('settings.aiBackends.fields.confirmReads')} htmlFor={id('confirm')} hint={t('settings.aiBackends.confirmReads.hint')}>
                    <SelectMenu id={id('confirm')} value={triState(row.confirm_reads)} options={triOptions(t, 'confirmReads', t('settings.aiBackends.confirmReads.auto'))} disabled={disabled}
                        onChange={(value) => onPatch(value === 'auto' ? {} : { confirm_reads: value === 'on' }, value === 'auto' ? ['confirm_reads'] : [])} />
                </RowField>
            )}
            {hasField(kind, 'benchmark') && <BenchmarkField {...props} />}
        </>
    );
};

export default OperationFields;
