import React from 'react';
import { useTranslation } from 'react-i18next';
import { TriangleAlert } from 'lucide-react';
import SelectMenu from '@rag-system/ui-kit/components/SelectMenu';
import type { SelectMenuOption } from '@rag-system/ui-kit/components/SelectMenu';
import type { AiAssignments, ModelBundle } from '../../../types/settings.generated';
import { assignChat, assignRows, assignedTranslationRowIds, chatBundles, effectiveCaptionRowIds, effectiveChatChoice } from '../aiAssignments';
import { eligibleRows, rowName } from './endpointRows';
import { PURPOSES } from './kinds';
import type { AiServiceKind, BackendRow, Purpose } from './kinds';
import type { AiBackendRowStatus } from './rowStatus';
import styles from './UsageAssignments.module.css';

/** The choice that is not a row: "使わない" for the captions, "チャットの既定と同じ" for the subtitles. */
const NONE = '';

/**
 * "何に使うか": the LLM rows each use runs on, written to `ai_assignments`
 * by row id. The three uses have one dropdown each. The chat's takes one
 * row, the model the chat opens on (ai-chat-default-single-2026-10-26.md),
 * or a bundle of rows that are the same model (ai-router-2026-11-01.md F5);
 * the captions' and the subtitles' take several (the backend picks one for
 * each piece of work), one by default. Speech, separation and the
 * generators are not here: every row of their service is used
 * (ai-purpose-assignments-2026-10-26.md).
 */
const UsageAssignments: React.FC<{
    rows: BackendRow[];
    /** The admin's bundles (`ai_model_bundles`): the chat's default may be one. */
    bundles: readonly ModelBundle[];
    assignments: AiAssignments;
    kinds: readonly AiServiceKind[];
    /** The captions' rows the server defaults to (`GET /config/ai-backends`), when asked. */
    defaultCaptionRows: string[] | undefined;
    statusOf: (row: BackendRow) => AiBackendRowStatus | undefined;
    disabled: boolean;
    onAssignments: (assignments: AiAssignments) => void;
}> = ({ rows, bundles, assignments, kinds, defaultCaptionRows, statusOf, disabled, onAssignments }) => {
    const { t } = useTranslation();
    const nameOf = (index: number) => rowName(rows[index], t(`settings.aiBackends.services.${rows[index].service}.label`, rows[index].service));

    /** The rows in effect for a use of several, or `[NONE]` for its choice that is not a row. */
    const chosenFor = (purpose: Exclude<Purpose, 'chat'>): string[] => {
        switch (purpose) {
            case 'caption': {
                const ids = effectiveCaptionRowIds(rows, assignments, defaultCaptionRows);
                return ids.length > 0 ? ids : [NONE];
            }
            case 'subtitle_translation':
                return assignedTranslationRowIds(rows, assignments) ?? [NONE];
        }
    };

    /** The setting after a pick: picking the choice that is not a row clears the rows, and the last row taken off falls back to it. */
    const pickedFor = (purpose: Exclude<Purpose, 'chat'>, next: string[], toggled: string): AiAssignments => {
        const ids = toggled === NONE ? [] : next.filter((id) => id !== NONE);
        switch (purpose) {
            case 'caption':
                return assignRows(assignments, 'caption', ids);
            case 'subtitle_translation':
                return assignRows(assignments, 'subtitle_translation', ids.length > 0 ? ids : null);
        }
    };

    const noneLabel: Partial<Record<Purpose, string>> = {
        caption: t('settings.aiBackends.purposes.unused'),
        subtitle_translation: t('settings.aiBackends.purposes.subtitle_translation.sameAsChat'),
    };

    const renderControl = (purpose: Purpose, indexes: number[]) => {
        const id = `ai-usage-${purpose}`;
        if (!indexes.length) {
            return <div className={styles.empty}>{t('settings.aiBackends.purposes.noRows')}</div>;
        }
        const rowOptions: SelectMenuOption[] = indexes.map((index) => ({ value: rows[index].id ?? '', label: nameOf(index), meta: rows[index].group }));
        if (purpose === 'chat') {
            // The bundles come after the rows, each saying how many rows serve it.
            const bundleOptions: SelectMenuOption[] = chatBundles(rows, bundles).map((bundle) => ({
                value: bundle.id,
                label: bundle.label || bundle.id,
                meta: t('settings.aiBackends.purposes.chat.bundle', {
                    rows: bundle.members.length,
                    names: bundle.members.flatMap((member) => {
                        const index = rows.findIndex((row) => row.id === member);
                        return index >= 0 ? [nameOf(index)] : [];
                    }).join('・'),
                }),
            }));
            return (
                <SelectMenu id={id} value={effectiveChatChoice(rows, bundles, assignments) ?? NONE} options={[...rowOptions, ...bundleOptions]} disabled={disabled}
                    placeholder={t('settings.aiBackends.purposes.chat.unset')}
                    onChange={(value) => value && onAssignments(assignChat(assignments, value))} />
            );
        }
        const none = noneLabel[purpose];
        const options: SelectMenuOption[] = [
            ...(none !== undefined ? [{ value: NONE, label: none }] : []),
            ...rowOptions,
        ];
        const chosen = chosenFor(purpose);
        // The index sends every image and video frame: a hosted API bills each.
        const billed = purpose === 'caption'
            && indexes.some((index) => chosen.includes(rows[index].id ?? NONE) && statusOf(rows[index])?.reach === 'hosted_api');
        return (
            <>
                <SelectMenu multiple id={id} value={chosen} options={options} disabled={disabled}
                    onChange={(next, toggled) => onAssignments(pickedFor(purpose, next, toggled))} />
                {billed && (
                    <div className={styles.warn}><TriangleAlert size={12} aria-hidden="true" /> {t('settings.aiBackends.purposes.caption.hosted')}</div>
                )}
            </>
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
                            {purpose === 'chat' && <div className="ui-field-hint">{t('settings.aiBackends.purposes.chat.hint')}</div>}
                        </div>
                        <div className={styles.control}>{renderControl(purpose, indexes)}</div>
                    </div>
                );
            })}
        </div>
    );
};

export default UsageAssignments;
