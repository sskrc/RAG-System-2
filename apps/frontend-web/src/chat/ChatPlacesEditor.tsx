/**
 * The places a run may write, delete or move under without a click: a list to
 * take places out of, and the app's place picker (or a typed path where the
 * app has none) to add one. A schedule's form and a conversation's places
 * (Issue #28, github-issues-19-30-2026-12-04.md) both use it. The paths are
 * kept as they are picked; the server normalizes them.
 */

import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FolderPlus, X } from 'lucide-react';
import { useChatHost } from './chatHost';
import { useHostWords } from './hostWords';
import { HostPart } from './partScope';
import { controls } from './chatControls';
import styles from './ChatPlacesEditor.module.css';

interface ChatPlacesEditorProps {
    places: readonly string[];
    onChange: (places: string[]) => void;
}

const ChatPlacesEditor: React.FC<ChatPlacesEditorProps> = ({ places, onChange }) => {
    const { t } = useTranslation();
    const { PlacePicker } = useChatHost();
    const say = useHostWords();
    const [picking, setPicking] = useState(false);
    const [typed, setTyped] = useState('');
    const add = (picked: string) => {
        const place = picked.trim();
        if (!place.startsWith('/')) return;
        if (!places.includes(place)) onChange([...places, place]);
        setTyped('');
    };

    return (
        <div className={styles.places}>
            {places.length > 0 && (
                <ul className={styles.placeList} aria-label={say('placesList', 'chat.places.list')}>
                    {places.map((place) => (
                        <li key={place} className={styles.placeRow}>
                            <span className={styles.placePath}>{place}</span>
                            <button
                                type="button"
                                className={controls.iconButton}
                                aria-label={t('chat.places.remove', { place })}
                                title={t('chat.places.remove', { place })}
                                onClick={() => onChange(places.filter((other) => other !== place))}
                            >
                                <X size={14} />
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            {PlacePicker ? (
                <button type="button" className={controls.secondaryAction} onClick={() => setPicking(true)}>
                    <FolderPlus size={14} />
                    {say('placesPick', 'chat.places.pick')}
                </button>
            ) : (
                <div className={styles.placeAdd}>
                    <input
                        className={controls.glassInput}
                        aria-label={say('placesType', 'chat.places.type')}
                        placeholder="/メモ"
                        value={typed}
                        onChange={(event) => setTyped(event.target.value)}
                    />
                    <button type="button" className={controls.secondaryAction} disabled={!typed.trim().startsWith('/')} onClick={() => add(typed)}>
                        {t('chat.places.add')}
                    </button>
                </div>
            )}
            <p className={controls.fieldHint}>{say('placesByPath', 'chat.places.byPath')}</p>
            {picking && PlacePicker && (
                <HostPart>
                    <PlacePicker
                        isOpen
                        onClose={() => setPicking(false)}
                        pick="folder"
                        icon={<FolderPlus size={20} />}
                        title={say('placesPickTitle', 'chat.places.pickTitle')}
                        submitLabel={t('chat.places.pickSubmit')}
                        onPick={(picked) => {
                            add(picked.place);
                            setPicking(false);
                        }}
                    />
                </HostPart>
            )}
        </div>
    );
};

export default ChatPlacesEditor;
