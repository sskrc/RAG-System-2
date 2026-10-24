import React from 'react';
import { useTranslation } from 'react-i18next';
import SelectMenu from '../../common/SelectMenu';
import type { SelectMenuOption } from '../../common/SelectMenu';
import RowField from './RowField';
import { hasField } from './kinds';
import type { ThinkingLevel, ThinkingSupport, ThinkingWire } from '../../../types/settings.generated';
import { triState } from './rowEditor';
import type { RowEditorProps } from './rowEditor';
import styles from './LlmFields.module.css';

/** `auto` is the field left out: the server's answer decides. */
type Thinking = ThinkingSupport | 'auto';
type Level = ThinkingLevel;

/**
 * The fields of a model row (T, L, and today's per-row values). An automatic
 * field shows what the server answered beside it; a field the server's answer
 * always wins over (images on Ollama and llama-server) shows only the answer.
 */
const LlmFields: React.FC<RowEditorProps> = ({ row, kind, status, disabled, idPrefix, onPatch }) => {
    const { t } = useTranslation();
    const auto = status?.auto;
    const answer = (key: 'thinking' | 'images', value: string | boolean | null | undefined) =>
        value === null || value === undefined
            ? t('settings.aiBackends.auto.notAsked')
            : t(`settings.aiBackends.auto.${key}.${String(value)}`);

    const thinking: Thinking = row.thinking ?? 'auto';
    const effectiveThinking = thinking === 'auto' ? auto?.thinking ?? null : thinking;
    const thinkingOptions: SelectMenuOption<Thinking>[] = [
        { value: 'auto', label: t('settings.aiBackends.thinking.auto', { answer: answer('thinking', auto?.thinking) }) },
        { value: 'toggle', label: t('settings.aiBackends.thinking.toggle'), meta: t('settings.aiBackends.thinking.toggleMeta') },
        { value: 'always', label: t('settings.aiBackends.thinking.always'), meta: t('settings.aiBackends.thinking.alwaysMeta') },
        { value: 'none', label: t('settings.aiBackends.thinking.none'), meta: t('settings.aiBackends.thinking.noneMeta') },
    ];
    // The depths the family's API takes, shallow to deep, as the API spells
    // them (thinking-levels-all-2026-10-24.md); none on a way of saying it
    // that has no depth.
    const familyLevels: readonly Level[] = row.thinking_wire === 'chat_template_kwargs' ? [] : kind?.thinking_levels ?? [];
    const levelOptions: SelectMenuOption<Level | 'default'>[] = [
        { value: 'default', label: t('settings.aiBackends.thinkingLevel.default') },
        ...familyLevels.map((level) => ({ value: level, label: level })),
    ];
    const wireOptions: SelectMenuOption<ThinkingWire>[] = (kind?.thinking_wires ?? []).map((wire) => ({
        value: wire,
        label: wire,
        meta: t(`settings.aiBackends.thinkingWire.${wire}`),
    }));
    const triOptions = (key: 'images' | 'confirmReads', autoLabel: string): SelectMenuOption<'auto' | 'on' | 'off'>[] => [
        { value: 'auto', label: autoLabel },
        { value: 'on', label: t(`settings.aiBackends.${key}.on`) },
        { value: 'off', label: t(`settings.aiBackends.${key}.off`) },
    ];
    // The server's answer wins on these rows: a manual choice would be ignored.
    const imagesAnswered = auto?.images !== null && auto?.images !== undefined && status?.reach !== 'hosted_api';
    const id = (field: string) => `${idPrefix}-${field}`;
    const offered: readonly Level[] = row.thinking_levels ?? [];

    return (
        <div className={styles.grid}>
            {hasField(kind, 'thinking') && (
                <RowField label={t('settings.aiBackends.fields.thinking')} htmlFor={id('thinking')} hint={t(`settings.aiBackends.thinking.hint.${effectiveThinking ?? 'unknown'}`)}>
                    <SelectMenu<Thinking> id={id('thinking')} value={thinking} options={thinkingOptions} disabled={disabled}
                        onChange={(value) => onPatch(value === 'auto' ? {} : { thinking: value }, value === 'auto' ? ['thinking'] : [])} />
                </RowField>
            )}
            {hasField(kind, 'thinking_level') && effectiveThinking !== 'none' && familyLevels.length > 0 && (
                <RowField label={t('settings.aiBackends.fields.thinkingLevel')} htmlFor={id('level')} hint={t('settings.aiBackends.thinkingLevel.hint')}>
                    <SelectMenu<Level | 'default'> id={id('level')} value={row.thinking_level ?? 'default'} options={levelOptions} disabled={disabled}
                        onChange={(value) => onPatch(value === 'default' ? {} : { thinking_level: value }, value === 'default' ? ['thinking_level'] : [])} />
                </RowField>
            )}
            {hasField(kind, 'thinking_levels') && effectiveThinking !== 'none' && familyLevels.length > 0 && (
                <RowField label={t('settings.aiBackends.fields.thinkingLevels')} hint={t('settings.aiBackends.thinkingLevels.hint')}>
                    <div className={styles.choices} role="group" aria-label={t('settings.aiBackends.fields.thinkingLevels')}>
                        {familyLevels.map((level) => (
                            <label key={level} className={styles.choice}>
                                <input type="checkbox" checked={offered.includes(level)} disabled={disabled}
                                    onChange={() => {
                                        const next = familyLevels.filter((other) => (other === level ? !offered.includes(level) : offered.includes(other)));
                                        onPatch(next.length ? { thinking_levels: next } : {}, next.length ? [] : ['thinking_levels']);
                                    }} />
                                <span>{level}</span>
                            </label>
                        ))}
                    </div>
                </RowField>
            )}
            {hasField(kind, 'thinking_wire') && wireOptions.length > 0 && effectiveThinking !== 'none' && (
                <RowField label={t('settings.aiBackends.fields.thinkingWire')} htmlFor={id('wire')} hint={t(`settings.aiBackends.thinkingWire.hint.${kind?.service}`)}>
                    <SelectMenu<ThinkingWire> id={id('wire')} value={row.thinking_wire ?? wireOptions[0].value} options={wireOptions} disabled={disabled}
                        onChange={(value) => onPatch({ thinking_wire: value })} />
                </RowField>
            )}
            {hasField(kind, 'images') && (
                <RowField label={t('settings.aiBackends.fields.images')} htmlFor={id('images')}
                    hint={imagesAnswered ? t('settings.aiBackends.images.answered') : t('settings.aiBackends.images.hint')}>
                    {imagesAnswered ? (
                        <div id={id('images')} className={styles.answer}>{answer('images', auto?.images)}</div>
                    ) : (
                        <SelectMenu id={id('images')} value={triState(row.images)} options={triOptions('images', t('settings.aiBackends.images.auto', { answer: answer('images', auto?.images) }))} disabled={disabled}
                            onChange={(value) => onPatch(value === 'auto' ? {} : { images: value === 'on' }, value === 'auto' ? ['images'] : [])} />
                    )}
                </RowField>
            )}
            {hasField(kind, 'context_length') && (
                <RowField label={t('settings.aiBackends.fields.contextLength')} htmlFor={id('ctx')} hint={t('settings.aiBackends.contextLength.hint')}>
                    <input id={id('ctx')} type="text" inputMode="numeric" className="glass-input" disabled={disabled}
                        value={row.context_length ?? ''}
                        placeholder={auto?.context_length
                            ? t('settings.aiBackends.contextLength.auto', { tokens: auto.context_length.toLocaleString() })
                            : t('settings.aiBackends.contextLength.unknown')}
                        onChange={(e) => {
                            const tokens = Number.parseInt(e.target.value.replace(/[^0-9]/g, ''), 10);
                            const ok = Number.isFinite(tokens) && tokens > 0;
                            onPatch(ok ? { context_length: tokens } : {}, ok ? [] : ['context_length']);
                        }} />
                </RowField>
            )}
            {hasField(kind, 'temperature') && (
                <RowField label={t('settings.aiBackends.fields.temperature')} htmlFor={id('temp')} hint={t('settings.aiBackends.temperature.hint')}>
                    <input id={id('temp')} type="text" inputMode="decimal" className="glass-input" disabled={disabled}
                        value={row.temperature ?? '0.2'} placeholder="0.2"
                        onChange={(e) => onPatch({ temperature: e.target.value })} />
                </RowField>
            )}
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
                    <SelectMenu id={id('confirm')} value={triState(row.confirm_reads)} options={triOptions('confirmReads', t('settings.aiBackends.confirmReads.auto'))} disabled={disabled}
                        onChange={(value) => onPatch(value === 'auto' ? {} : { confirm_reads: value === 'on' }, value === 'auto' ? ['confirm_reads'] : [])} />
                </RowField>
            )}
        </div>
    );
};

export default LlmFields;
