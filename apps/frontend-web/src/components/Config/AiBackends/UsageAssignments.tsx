import React from 'react';
import { useTranslation } from 'react-i18next';
import { TriangleAlert } from 'lucide-react';
import SelectMenu from '@rag-system/ui-kit/components/SelectMenu';
import type { SelectMenuOption } from '@rag-system/ui-kit/components/SelectMenu';
import type { AiAssignments, Purpose } from '../../../types/settings.generated';
import type { AiBackendsReport } from '../../../types/api.generated';
import { assignChat, assignModels, captionChoice, chatChoice, choicesFor, routerAway, translationChoice } from '../aiAssignments';
import type { ModelChoice } from '../aiAssignments';
import styles from './UsageAssignments.module.css';

/**
 * Every use this panel assigns models to, in the order it lists them. Speech,
 * separation and the generators are not assigned: the router picks among
 * their rows (ai-purpose-assignments-2026-10-26.md).
 */
const PURPOSES: readonly Purpose[] = ['chat', 'caption', 'subtitle_translation'];

/** The choice that is not a model: "使わない" for the captions, "チャットの既定と同じ" for the subtitles. */
const NONE = '';

/**
 * "何に使うか": the model each use asks, written to `ai_assignments` by the
 * id AI-Router lists it under (a row's id, or a bundle's name). The three uses
 * have one dropdown each. The chat's takes one model, the one the chat opens
 * on (ai-chat-default-single-2026-10-26.md); the captions' and the
 * subtitles' take several (the first that answers is asked), one by default.
 * Bundles are chosen as rows are: which row of a bundle answers is the
 * router's (ai-router-2026-11-01.md C5a). The list is the router's, as the
 * backend last read it; with the router away the saved values are shown as
 * they are, and the screen says so. Speech, separation and the generators are
 * not here: the router picks among their rows
 * (ai-purpose-assignments-2026-10-26.md).
 */
const UsageAssignments: React.FC<{
    /** The backend's report: the router's models and where each use goes now. None on the setup page. */
    report: AiBackendsReport | undefined;
    assignments: AiAssignments;
    disabled: boolean;
    onAssignments: (assignments: AiAssignments) => void;
}> = ({ report, assignments, disabled, onAssignments }) => {
    const { t } = useTranslation();
    const models = report?.models ?? [];
    const away = routerAway(report);

    const optionFor = (choice: ModelChoice): SelectMenuOption => {
        const { model } = choice;
        if (!model) return { value: choice.id, label: choice.id, meta: t('settings.aiBackends.purposes.notListed') };
        const meta = model.kind === 'bundle'
            ? t('settings.aiBackends.purposes.bundle', { rows: model.rows ?? 0, up: model.up ?? 0 })
            : model.model !== model.label ? model.model : undefined;
        const down = model.state === 'down' ? t('settings.aiBackends.purposes.down') : undefined;
        return { value: model.id, label: model.label, meta: [meta, down].filter(Boolean).join(' · ') || undefined };
    };

    /** The models in effect for a use of several, or `[NONE]` for its choice that is not a model. */
    const chosenFor = (purpose: Exclude<Purpose, 'chat'>): string[] => {
        const ids = purpose === 'caption' ? captionChoice(report, assignments) : translationChoice(assignments) ?? [];
        return ids.length > 0 ? ids : [NONE];
    };

    /** The setting after a pick: picking the choice that is not a model clears the models, and the last model taken off falls back to it. */
    const pickedFor = (purpose: Exclude<Purpose, 'chat'>, next: string[], toggled: string): AiAssignments => {
        const ids = toggled === NONE ? [] : next.filter((id) => id !== NONE);
        return assignModels(assignments, purpose, purpose === 'caption' ? ids : ids.length > 0 ? ids : null);
    };

    const noneLabel: Partial<Record<Purpose, string>> = {
        caption: t('settings.aiBackends.purposes.unused'),
        subtitle_translation: t('settings.aiBackends.purposes.subtitle_translation.sameAsChat'),
    };

    const renderControl = (purpose: Purpose) => {
        const id = `ai-usage-${purpose}`;
        const choices = choicesFor(models, assignments, purpose);
        const options: SelectMenuOption[] = choices.map(optionFor);
        if (purpose === 'chat') {
            return (
                <SelectMenu id={id} value={chatChoice(report, assignments) ?? NONE} options={options} disabled={disabled}
                    placeholder={t('settings.aiBackends.purposes.chat.unset')}
                    onChange={(value) => value && onAssignments(assignChat(assignments, value))} />
            );
        }
        const none = noneLabel[purpose];
        const chosen = chosenFor(purpose);
        // The index sends every image and video frame: a hosted API bills each.
        const billed = purpose === 'caption' && models.some((model) => model.external && chosen.includes(model.id));
        return (
            <>
                <SelectMenu multiple id={id} value={chosen} options={[...(none !== undefined ? [{ value: NONE, label: none }] : []), ...options]} disabled={disabled}
                    onChange={(next, toggled) => onAssignments(pickedFor(purpose, next, toggled))} />
                {billed && (
                    <div className={styles.warn}><TriangleAlert size={12} aria-hidden="true" /> {t('settings.aiBackends.purposes.caption.hosted')}</div>
                )}
            </>
        );
    };

    return (
        <div className={styles.table}>
            {away && (
                <div className={styles.away} role="note">
                    <TriangleAlert size={12} aria-hidden="true" /> {t(`settings.aiBackends.purposes.away.${away}`)}
                </div>
            )}
            {PURPOSES.map((purpose) => (
                <div key={purpose} className={styles.row}>
                    <div className={styles.what}>
                        <label className="ui-field-label" htmlFor={`ai-usage-${purpose}`}>{t(`settings.aiBackends.purposes.${purpose}.title`)}</label>
                        {purpose === 'chat' && <div className="ui-field-hint">{t('settings.aiBackends.purposes.chat.hint')}</div>}
                    </div>
                    <div className={styles.control}>{renderControl(purpose)}</div>
                </div>
            ))}
        </div>
    );
};

export default UsageAssignments;
