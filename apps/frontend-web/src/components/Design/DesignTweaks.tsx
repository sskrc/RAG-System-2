import React from 'react';
import { useTranslation } from 'react-i18next';
import { RotateCcw } from 'lucide-react';
import { controls } from '../../chat/chatControls';
import type { TweakControl, TweakValues } from './designEdits';
import styles from './DesignTweaks.module.css';

interface DesignTweaksProps {
    controls: TweakControl[];
    /** What each variable is now: the page's own, or what the user set. */
    values: TweakValues;
    onChange: (name: string, value: string) => void;
    onReset: () => void;
}

const numberOf = (value: string | undefined, fallback: number) => {
    const parsed = Number.parseFloat(value ?? '');
    return Number.isFinite(parsed) ? parsed : fallback;
};

/**
 * The page's tweak controls (design-workspace-2026-11-23.md D7): the model
 * declares which of its CSS variables are worth moving, with a range or a few
 * choices, and the canvas redraws as they move. Nothing is asked of the model;
 * "keep as a version" files the values.
 */
const DesignTweaks: React.FC<DesignTweaksProps> = ({ controls: list, values, onChange, onReset }) => {
    const { t } = useTranslation();
    return (
        <aside className={styles.panel} aria-label={t('design.tweaks.title')}>
            <div className={styles.head}>
                <span className={styles.title}>{t('design.tweaks.title')}</span>
                <button type="button" className={controls.iconButton} aria-label={t('design.tweaks.reset')} title={t('design.tweaks.reset')} onClick={onReset}>
                    <RotateCcw size={14} />
                </button>
            </div>
            {list.map((control) => (
                <div key={control.name} className={styles.control}>
                    <span className={controls.fieldLabel}>{control.label}</span>
                    {control.kind === 'range' ? (
                        <span className={styles.range}>
                            <input
                                className={styles.rangeInput}
                                type="range"
                                min={control.min}
                                max={control.max}
                                step={control.step}
                                aria-label={control.label}
                                value={numberOf(values[control.name], control.min)}
                                onChange={(event) => onChange(control.name, `${event.target.value}${control.unit}`)}
                            />
                            <span className={styles.value}>{values[control.name] || '—'}</span>
                        </span>
                    ) : (
                        <span className={styles.choices} role="group" aria-label={control.label}>
                            {control.options.map((option) => {
                                const on = (values[control.name] ?? '').toLowerCase() === option.toLowerCase();
                                const color = /^(#|rgb|hsl|oklch|oklab)/i.test(option);
                                return (
                                    <button
                                        key={option}
                                        type="button"
                                        className={`${styles.choice}${on ? ` ${styles.choiceOn}` : ''}`}
                                        aria-pressed={on}
                                        aria-label={option}
                                        title={option}
                                        onClick={() => onChange(control.name, option)}
                                    >
                                        {/* The swatch is the option's own color: the value the page will be drawn in. */}
                                        {color ? <span className={styles.swatch} style={{ background: option }} /> : <span className={styles.word}>{option}</span>}
                                    </button>
                                );
                            })}
                        </span>
                    )}
                </div>
            ))}
        </aside>
    );
};

export default DesignTweaks;
