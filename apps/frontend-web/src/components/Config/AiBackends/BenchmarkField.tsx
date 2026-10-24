import React from 'react';
import { useTranslation } from 'react-i18next';
import { TriangleAlert } from 'lucide-react';
import type { RowEditorProps } from './rowEditor';
import styles from './BenchmarkField.module.css';

/**
 * Whether the row is measured (X): one switch on every row. Its default comes
 * from the server (off for a hosted API that bills each call, and for the
 * generators); turning it on for a hosted API says what that costs.
 */
const BenchmarkField: React.FC<RowEditorProps> = ({ row, kind, status, disabled, idPrefix, onPatch }) => {
    const { t } = useTranslation();
    const fallback = status?.benchmark_default ?? kind?.benchmark_by_default ?? true;
    const on = row.benchmark ?? fallback;
    const id = `${idPrefix}-benchmark`;
    return (
        <div className={styles.block}>
            <label className={styles.switchRow} htmlFor={id}>
                <span className="switch">
                    <input id={id} type="checkbox" checked={on} disabled={disabled}
                        onChange={(e) => onPatch(e.target.checked === fallback ? {} : { benchmark: e.target.checked }, e.target.checked === fallback ? ['benchmark'] : [])} />
                    <span className="slider round" />
                </span>
                <span className={styles.text}>
                    <span className={styles.label}>{t('settings.aiBackends.fields.benchmark')}</span>
                    <span className="ui-field-hint">
                        {on ? t('settings.aiBackends.benchmark.onHint') : t('settings.aiBackends.benchmark.offHint')}
                        {row.benchmark === undefined && ` ${t(fallback ? 'settings.aiBackends.benchmark.defaultOn' : 'settings.aiBackends.benchmark.defaultOff')}`}
                    </span>
                </span>
            </label>
            {on && (status?.benchmark?.billed ?? status?.reach === 'hosted_api') && (
                <div className={styles.billing} role="note">
                    <TriangleAlert size={14} aria-hidden="true" />
                    {t('settings.aiBackends.benchmark.billing')}
                </div>
            )}
        </div>
    );
};

export default BenchmarkField;
