import React from 'react';
import { useTranslation } from 'react-i18next';
import { apiUrl, routes } from '../../../lib/api';
import { useApiResource } from '../../../hooks/useApiResource';
import type { SpeechEngine } from '../../../types/api.generated';
import styles from './SpeechCredits.module.css';

/**
 * What the speech engine says of itself: its name, version and licence, and
 * the credits it asks to be shown (a training set's attribution). They come
 * from the engine (`GET /ai/speech/engine`), so replacing the engine replaces
 * the credits with no change here.
 */
const SpeechCredits: React.FC = () => {
    const { t } = useTranslation();
    const engine = useApiResource<SpeechEngine>(apiUrl(routes.aiSpeechEngine)).data;
    if (!engine) return null;
    if (!engine.available || !engine.about) {
        return <div className="ui-field-hint">{t('settings.aiBackends.credits.unavailable')}</div>;
    }
    const { about } = engine;
    const identity = [about.engine, about.version, about.model, about.license].filter(Boolean).join(' · ');
    return (
        <div className={styles.credits}>
            <div className={styles.identity}>{identity}</div>
            {about.credits.length === 0 && <div className="ui-field-hint">{t('settings.aiBackends.credits.none')}</div>}
            <ul className={styles.list}>
                {about.credits.map((credit) => (
                    <li key={`${credit.text}|${credit.url ?? ''}`}>
                        {credit.url
                            ? <a href={credit.url} target="_blank" rel="noopener noreferrer">{credit.text}</a>
                            : credit.text}
                    </li>
                ))}
            </ul>
        </div>
    );
};

export default SpeechCredits;
