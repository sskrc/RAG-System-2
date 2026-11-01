import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AudioLines, Check, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ShortcutModalScope } from '@rag-system/ui-kit/shortcuts';
import { useRagSpeech } from '../../../../../hooks/useRagSpeech';
import { pickVoice } from '@rag-system/ui-kit/speech/useSpeech';
import { dubLanguages } from './dubLanguages';
import type { DubState } from './dubSession';
import type { useDubbing } from './useDubbing';
import styles from './DubControl.module.css';

interface DubControlProps {
    /** The page's dub (`useDubbing`, which the player owns: its caption follows what is spoken). */
    dub: ReturnType<typeof useDubbing>;
    /** A share's visitor has no dub: it spends the server's engines. */
    shareToken?: string;
    /** The server can make a dub now: the separation, the speech and the translation all answer (`/jobs/capabilities` `dubbing`). */
    offered: boolean;
}

/** The gap below the menu (its `bottom` offset) and above it, to the player's top edge. */
const MENU_MARGIN_PX = 16;

/** Whether a dub is going, or being made ready. */
const isOn = (state: DubState) => state.phase === 'preparing' || state.phase === 'on' || state.phase === 'waiting';

/**
 * The video player's dub: a button in the controls and its menu. Pick a
 * language and the film's own sound goes, its instrumental is made a minute
 * at a time, and the translated lines are read in a voice over it
 * (chat-features-2026-10-22.md I4). The languages offered are those the
 * speech engine has a voice for. Where the dub cannot be made (an engine it
 * takes is not set up or does not answer, or no voice), there is no button:
 * nothing tells of a dub there is not (ai-feature-availability-2026-10-27.md).
 * One already going keeps its button, to be stopped.
 */
const DubControl: React.FC<DubControlProps> = ({ dub, shareToken, offered }) => {
    const { t, i18n } = useTranslation();
    const speech = useRagSpeech();
    const [open, setOpen] = useState(false);
    const rootRef = useRef<HTMLDivElement>(null);
    const menuRef = useRef<HTMLDivElement>(null);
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

    // The menu hangs above the controls overlay (its offset parent). On a
    // short player its rows outgrow the room up there and ran off the top;
    // cap it to that room and let it scroll.
    useLayoutEffect(() => {
        const menu = menuRef.current;
        if (!open || !menu) return;
        const fit = () => {
            const overlay = menu.offsetParent;
            if (!(overlay instanceof HTMLElement)) return;
            menu.style.maxHeight = `${Math.max(overlay.offsetTop - MENU_MARGIN_PX, 0)}px`;
        };
        fit();
        window.addEventListener('resize', fit);
        return () => window.removeEventListener('resize', fit);
    }, [open]);

    if (shareToken) return null;
    if (!on && (!offered || !speech.available || languages.length === 0)) return null;

    const begin = (tag: string) => {
        const voice = pickVoice(speech.voices.filter((candidate) => candidate.lang === tag.split('-')[0]), tag);
        if (!voice) return;
        dub.start(tag, voice);
        setOpen(false);
    };
    const label = t('preview.dub.title');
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
                title={label}
                className={`vw-media-btn${on ? ' is-active' : ''}`}
            >
                {dub.state.phase === 'preparing' || dub.state.phase === 'waiting' ? <Loader2 size={18} className="animate-spin" /> : <AudioLines size={18} />}
            </button>
            {open && <ShortcutModalScope onClose={() => setOpen(false)} />}
            {open && (
                <div ref={menuRef} role="menu" aria-label={label} className={`vw-plate vw-plate--menu ${styles.menu}`}>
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
