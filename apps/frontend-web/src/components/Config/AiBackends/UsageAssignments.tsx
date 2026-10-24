import React from 'react';
import { useTranslation } from 'react-i18next';
import { TriangleAlert } from 'lucide-react';
import SelectMenu from '../../common/SelectMenu';
import type { SelectMenuOption } from '../../common/SelectMenu';
import type { AiAssignments } from '../../../types/settings.generated';
import { effectiveCaptionRowIds, effectiveChatRowId, withCaption } from '../aiAssignments';
import { assignUse, eligibleRows, rowName } from './endpointRows';
import { PURPOSES } from './kinds';
import type { AiServiceKind, BackendRow, Purpose } from './kinds';
import type { AiBackendRowStatus } from './rowStatus';
import styles from './UsageAssignments.module.css';

const NONE = '';

/**
 * "何に使うか": for each use, the rows that do it. Today's per-row caption
 * check and chat-default radio live here, beside the uses S adds; all of them
 * are written to `ai_assignments`, by row id.
 */
const UsageAssignments: React.FC<{
    rows: BackendRow[];
    assignments: AiAssignments;
    kinds: readonly AiServiceKind[];
    /** The captions' rows the server defaults to (`GET /config/ai-backends`), when asked. */
    defaultCaptionRows: string[] | undefined;
    statusOf: (row: BackendRow) => AiBackendRowStatus | undefined;
    disabled: boolean;
    onAssignments: (assignments: AiAssignments) => void;
}> = ({ rows, assignments, kinds, defaultCaptionRows, statusOf, disabled, onAssignments }) => {
    const { t } = useTranslation();
    const nameOf = (index: number) => rowName(rows[index], t(`settings.aiBackends.services.${rows[index].service}.label`, rows[index].service));
    const optionsFor = (indexes: number[], noneLabel?: string): SelectMenuOption[] => [
        ...(noneLabel !== undefined ? [{ value: NONE, label: noneLabel }] : []),
        ...indexes.map((index) => ({ value: rows[index].id ?? '', label: nameOf(index), meta: rows[index].group })),
    ];

    const renderControl = (purpose: Purpose, indexes: number[]) => {
        const id = `ai-usage-${purpose}`;
        if (!indexes.length) {
            return <div className={styles.empty}>{t('settings.aiBackends.purposes.noRows', { service: t(`settings.aiBackends.purposes.${purpose}.needs`) })}</div>;
        }
        if (purpose === 'caption') {
            const checked = effectiveCaptionRowIds(rows, assignments, defaultCaptionRows);
            return (
                <div className={styles.checks} id={id}>
                    {indexes.map((index) => {
                        const rowId = rows[index].id;
                        const hosted = statusOf(rows[index])?.reach === 'hosted_api';
                        const on = !!rowId && checked.includes(rowId);
                        return (
                            <label key={rowId ?? index} className={styles.check}>
                                <input type="checkbox" checked={on} disabled={disabled || !rowId}
                                    onChange={(e) => rowId && onAssignments(withCaption(rows, assignments, rowId, e.target.checked, defaultCaptionRows))} />
                                {nameOf(index)}
                                {hosted && on && (
                                    <span className={styles.warn}><TriangleAlert size={12} aria-hidden="true" /> {t('settings.aiBackends.purposes.caption.hosted')}</span>
                                )}
                            </label>
                        );
                    })}
                </div>
            );
        }
        if (purpose === 'chat') {
            return (
                <SelectMenu id={id} value={effectiveChatRowId(rows, assignments) ?? NONE} options={optionsFor(indexes)} disabled={disabled}
                    placeholder={t('settings.aiBackends.purposes.chat.unset')}
                    onChange={(value) => onAssignments(assignUse(assignments, 'chat', value || null))} />
            );
        }
        const noneLabel = t(purpose === 'subtitle_translation' ? 'settings.aiBackends.purposes.subtitle_translation.sameAsChat' : 'settings.aiBackends.purposes.unused');
        return (
            <SelectMenu id={id} value={assignments[purpose] ?? NONE} options={optionsFor(indexes, noneLabel)} disabled={disabled}
                onChange={(value) => onAssignments(assignUse(assignments, purpose, value || null))} />
        );
    };

    return (
        <div className={styles.table}>
            {PURPOSES.map((purpose) => {
                const indexes = eligibleRows(rows, kinds, purpose);
                return (
                    <div key={purpose} className={styles.row}>
                        <div className={styles.what}>
                            <label className="ui-field-label" htmlFor={`ai-usage-${purpose}`}>{t(`settings.aiBackends.purposes.${purpose}.title`)}</label>
                            <div className="ui-field-hint">{t(`settings.aiBackends.purposes.${purpose}.hint`)}</div>
                        </div>
                        <div className={styles.control}>{renderControl(purpose, indexes)}</div>
                    </div>
                );
            })}
        </div>
    );
};

export default UsageAssignments;
