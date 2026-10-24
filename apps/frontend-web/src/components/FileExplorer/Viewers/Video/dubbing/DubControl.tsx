import React, { useEffect, useRef, useState } from 'react';
import { AudioLines, Check, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ShortcutModalScope } from '../../../../../shortcuts';
import { useSpeech, pickVoice } from '../../../../../hooks/useSpeech';
import { dubLanguages } from './dubLanguages';
import type { FilmElement, DubState } from './dubSession';
import { useDubbing } from './useDubbing';
import styles from './DubControl.module.css';

interface DubControlProps {
    fileUuid: string;
    /** A share's visitor has no dub: it spends the server's engines. */
    shareToken?: string;
    getFilm: () => FilmElement | null;
}

/** Whether a dub is going, or being made ready. */
const isOn = (state: DubState) => state.phase === 'preparing' || state.phase === 'on' || state.phase === 'waiting';

/**
 * The video player's dub: a button in the controls and its menu. Pick a
 * language and the film's own sound goes, its instrumental is made a minute
 * at a time, and the translated lines are read in a voice over it
 * (chat-features-2026-10-22.md I4). The languages offered are those the
 * speech engine has a voice for.
 */
const DubControl: React.FC<DubControlProps> = ({ fileUuid, shareToken, getFilm }) => {
    const { t, i18n } = useTranslation();
    const speech = useSpeech();
    const dub = useDubbing(fileUuid, getFilm);
    const [open, setOpen] = useState(false);
    const rootRef = useRef<HTMLDivElement>(null);
    const languages = dubLanguages(speech.voices);
    const on = isOn(dub.state);

    useEffect(() => {
        if (!open) return;
        const close = (event: PointerEvent) => {
            const target = event.target;
            if (rootRef.current && target instanceof Node && rootRef.current.contains(target)) return;
            setOpen(false);
        };
        document.addEventListener('pointerdown', close);
        return () => document.removeEventListener('pointerdown', close);
    }, [open]);

    if (shareToken) return null;

    const begin = (tag: string) => {
        const voice = pickVoice(speech.voices.filter((candidate) => candidate.lang === tag.split('-')[0]), speech.voice, tag);
        if (!voice) return;
        dub.start(tag, voice);
        setOpen(false);
    };
    const label = t('preview.dub.title');
    const unavailable = !speech.available || languages.length === 0;
    const status = dub.state.phase === 'failed' ? t(`preview.dub.failure.${dub.state.failure ?? 'failed'}`) : statusText(t, dub.state);

    return (
        <div ref={rootRef} className={styles.control}>
            <button
                type="button"
                onClick={() => setOpen((was) => !was)}
                aria-haspopup="menu"
                aria-expanded={open}
                aria-pressed={on}
                aria-label={label}
                title={unavailable ? t('preview.dub.unavailable') : label}
                className={`vw-media-btn${on ? ' is-active' : ''}`}
            >
                {dub.state.phase === 'preparing' || dub.state.phase === 'waiting' ? <Loader2 size={18} className="animate-spin" /> : <AudioLines size={18} />}
            </button>
            {open && <ShortcutModalScope onClose={() => setOpen(false)} />}
            {open && (
                <div role="menu" aria-label={label} className={`vw-plate vw-plate--menu ${styles.menu}`}>
                    <div className={`vw-plate-dim ${styles.title}`}>{label}</div>
                    {on ? (
                        <>
                            <p className={styles.status} role="status">{status}</p>
                            {dub.state.segments > 0 && <progress className={styles.progress} max={dub.state.segments} value={dub.state.ready} aria-label={t('preview.dub.progress')} />}
                            <button type="button" role="menuitem" className="vw-media-menu-row" onClick={() => { dub.stop(); setOpen(false); }}>
                                {t('preview.dub.stop')}
                            </button>
                        </>
                    ) : (
                        <>
                            {dub.state.phase === 'failed' && <p className={styles.failure} role="alert">{status}</p>}
                            {unavailable ? (
                                <p className={styles.status}>{t('preview.dub.unavailable')}</p>
                            ) : (
                                <>
                                    <div className={`vw-plate-dim ${styles.subtitle}`}>{t('preview.dub.language')}</div>
                                    {languages.map(({ tag, name }) => (
                                        <button
                                            key={tag}
                                            type="button"
                                            role="menuitemradio"
                                            aria-checked={false}
                                            className="vw-media-menu-row"
                                            lang={tag}
                                            onClick={() => begin(tag)}
                                        >
                                            <span>{name}</span>
                                            {tag === i18n.language.split('-')[0] && <Check size={16} aria-hidden />}
                                        </button>
                                    ))}
                                    <p className={styles.note}>{t('preview.dub.note')}</p>
                                </>
                            )}
                        </>
                    )}
                </div>
            )}
        </div>
    );
};

const statusText = (t: (key: string, options?: Record<string, unknown>) => string, state: DubState): string => {
    if (state.phase === 'preparing') return t('preview.dub.preparing', { ready: state.ready, segments: state.segments, lines: state.lines });
    if (state.phase === 'waiting') return t('preview.dub.waiting');
    if (state.phase === 'on') return t('preview.dub.on', { ready: state.ready, segments: state.segments });
    return '';
};

export default DubControl;
