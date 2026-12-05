import React, { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChefHat, Timer } from 'lucide-react';
import ViewModeTabs from '../../Common/ViewModeTabs';
import RawText from './RawText';
import { formatAmount, type Recipe, type RecipeIngredient, type RecipeStep, type RecipeToken } from './recipe';
import styles from './RecipeView.module.css';

interface RecipeViewProps {
    recipes: Recipe[];
    filename: string;
    decode: () => string;
}

const SCALES = [0.5, 1, 2, 3, 4];

const amountOf = (ing: RecipeIngredient, scale: number): string => {
    const q = ing.qty !== null ? formatAmount(ing.qty * scale) : ing.qtyText;
    return [q, ing.unit].filter(Boolean).join(' ');
};

const Step: React.FC<{ step: RecipeStep; scale: number }> = ({ step, scale }) => (
    <li className={styles.step}>
        {step.tokens.map((tok: RecipeToken, i) => {
            if (tok.t === 'text') return <React.Fragment key={i}>{tok.v}</React.Fragment>;
            if (tok.t === 'ing') {
                const a = amountOf(tok.ing, scale);
                return <span key={i} className={styles.ing}>{tok.ing.name}{a && <span className={styles.qty}> ({a})</span>}</span>;
            }
            if (tok.t === 'cook') return <span key={i} className={styles.cook}>{tok.name}</span>;
            const dur = [tok.qty !== null ? formatAmount(tok.qty) : tok.qtyText, tok.unit].filter(Boolean).join(' ');
            return <span key={i} className={styles.timer}><Timer size={12} />{tok.name ? `${tok.name} ` : ''}{dur}</span>;
        })}
    </li>
);

/** A recipe: ingredients that scale with a multiplier, and the method. */
const RecipeView: React.FC<RecipeViewProps> = ({ recipes, filename, decode }) => {
    const { t } = useTranslation();
    const [index, setIndex] = useState(0);
    const [scale, setScale] = useState(1);
    const [raw, setRaw] = useState(false);
    const recipe = recipes[Math.min(index, recipes.length - 1)];
    const groups = useMemo(() => {
        const map = new Map<string, RecipeIngredient[]>();
        for (const ing of recipe.ingredients) map.set(ing.group, [...(map.get(ing.group) ?? []), ing]);
        return [...map];
    }, [recipe]);
    const decodeText = useCallback(() => decode(), [decode]);
    const servings = recipe.servings !== null ? Math.round(recipe.servings * scale * 100) / 100 : null;

    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <ChefHat size={16} />
                <span className="vw-bar-title">{filename}</span>
                {recipes.length > 1 && (
                    <select className="vw-field" value={index} aria-label={t('preview.hobbyData.recipe.pick')} onChange={e => setIndex(Number(e.target.value))}>
                        {recipes.map((r, i) => <option key={i} value={i}>{r.title || `#${i + 1}`}</option>)}
                    </select>
                )}
                <div className="vw-bar-actions">
                    <ViewModeTabs
                        active={raw ? 'raw' : 'recipe'}
                        onChange={k => setRaw(k === 'raw')}
                        items={[{ key: 'recipe', label: t('preview.hobbyData.recipe.title') }, { key: 'raw', label: t('preview.hobbyData.raw') }]}
                    />
                </div>
            </div>
            {raw && <RawText decode={decodeText} />}
            {!raw && (
                <div className={`vw-scroll ${styles.page}`}>
                    <h2 className={styles.title}>{recipe.title || filename}</h2>
                    {recipe.meta.length > 0 && (
                        <div className="vw-kv">
                            {recipe.meta.map(([k, v], i) => (
                                <React.Fragment key={i}>
                                    <span className="vw-kv-key">{k}</span>
                                    <span className="vw-kv-value">{v}</span>
                                </React.Fragment>
                            ))}
                        </div>
                    )}
                    <div className={styles.scaleBar}>
                        <span>{t('preview.hobbyData.recipe.scale')}</span>
                        {SCALES.map(s => (
                            <button key={s} type="button" className="ui-icon-button" aria-pressed={scale === s} onClick={() => setScale(s)}>{`×${s === 0.5 ? '½' : s}`}</button>
                        ))}
                        <input
                            type="number"
                            min={0.1}
                            step={0.5}
                            className="vw-field vw-field--numeric"
                            value={scale}
                            aria-label={t('preview.hobbyData.recipe.scale')}
                            onChange={e => { const v = Number(e.target.value); if (Number.isFinite(v) && v > 0 && v <= 100) setScale(v); }}
                        />
                        {servings !== null && <span className={styles.servings}>{t('preview.hobbyData.recipe.servings', { n: servings })}</span>}
                    </div>
                    <div className={styles.columns}>
                        <section className={styles.ingredients}>
                            <div className="vw-section">{t('preview.hobbyData.recipe.ingredients')}</div>
                            {groups.map(([group, list]) => (
                                <div key={group}>
                                    {group && <div className={styles.group}>{group}</div>}
                                    <ul className={styles.ingList}>
                                        {list.map((ing, i) => (
                                            <li key={i} className={styles.ingRow}>
                                                <span className={styles.amount}>{amountOf(ing, scale)}</span>
                                                <span>{ing.name}{ing.note && <span className={styles.qty}> ({ing.note})</span>}</span>
                                            </li>
                                        ))}
                                    </ul>
                                </div>
                            ))}
                            {recipe.cookware.length > 0 && (
                                <>
                                    <div className="vw-section">{t('preview.hobbyData.recipe.cookware')}</div>
                                    <ul className={styles.ingList}>{recipe.cookware.map(c => <li key={c}>{c}</li>)}</ul>
                                </>
                            )}
                        </section>
                        <section className={styles.method}>
                            <div className="vw-section">{t('preview.hobbyData.recipe.method')}</div>
                            <ol className={styles.steps}>
                                {recipe.steps.map((s, i) => (
                                    // A heading is printed where the section changes.
                                    <React.Fragment key={i}>
                                        {s.section && s.section !== recipe.steps[i - 1]?.section && <div className={styles.group}>{s.section}</div>}
                                        <Step step={s} scale={scale} />
                                    </React.Fragment>
                                ))}
                            </ol>
                            {recipe.notes.map((n, i) => <p key={i} className={styles.noteText}>{n}</p>)}
                        </section>
                    </div>
                </div>
            )}
        </div>
    );
};

export default RecipeView;
