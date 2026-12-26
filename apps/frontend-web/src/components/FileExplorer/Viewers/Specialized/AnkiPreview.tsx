import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Layers, Loader2 } from 'lucide-react';
import { apiClient, errorMessage } from '../../../../lib/api';
import { useFileUrls } from '../Common/ShareContext';
import { ankiFieldText } from './anki/ankiText';
import styles from './AnkiPreview.module.css';

/** What the server reads of an Anki package (`common::anki_preview`). */
interface AnkiCollection {
    source: string;
    decks: { name: string; cards: number }[];
    models: { name: string; fields: string[] }[];
    notes: { model: string; deck: string; fields: string[]; tags: string }[];
    total_notes: number;
    total_cards: number;
    truncated?: boolean;
}

interface AnkiPreviewProps {
    fileUuid: string;
    shareToken?: string;
}

const ALL_DECKS = '';

const AnkiPreview: React.FC<AnkiPreviewProps> = ({ fileUuid, shareToken }) => {
    const { t } = useTranslation();
    const { ankiCardsUrl } = useFileUrls({ shareToken });
    const [loaded, setLoaded] = useState<{ key: string; collection?: AnkiCollection; error?: string } | null>(null);
    const [deck, setDeck] = useState(ALL_DECKS);
    const key = `${fileUuid}\n${shareToken ?? ''}`;

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        void (async () => {
            try {
                const res = await apiClient.get<AnkiCollection>(ankiCardsUrl(fileUuid), { signal });
                if (!signal.aborted) setLoaded({ key, collection: res.data });
            } catch (e) {
                if (!signal.aborted) setLoaded({ key, error: errorMessage(e, t('preview.anki.error')) });
            }
        })();
        return () => {
            controller.abort();
        };
    }, [fileUuid, key, ankiCardsUrl, t]);

    const current = loaded?.key === key ? loaded : null;
    const collection = current?.collection;
    const shown = useMemo(
        () => (collection?.notes ?? []).filter((note) => deck === ALL_DECKS || note.deck === deck),
        [collection, deck],
    );

    if (!current) {
        return (
            <div className="status-pane status-pane--stacked">
                <Loader2 className="animate-spin" size={32} />
                <span>{t('preview.anki.reading')}</span>
            </div>
        );
    }
    if (!collection) {
        return (
            <div className="status-pane status-pane--stacked status-pane--padded status-pane--error">
                <AlertCircle size={32} />
                <span>{current.error}</span>
            </div>
        );
    }

    return (
        <div className="vw-shell vw-shell--row">
            <div className={`vw-panel vw-panel--left vw-panel--stack ${styles.decksPanel}`}>
                <div className="vw-section">
                    <Layers size={14} />
                    {t('preview.anki.decks', { count: collection.decks.length })}
                </div>
                <div className={`vw-scroll ${styles.deckList}`}>
                    <button
                        type="button"
                        onClick={() => setDeck(ALL_DECKS)}
                        aria-pressed={deck === ALL_DECKS}
                        className={`vw-row${deck === ALL_DECKS ? ' is-active' : ''}`}
                    >
                        <span className="vw-row-name">{t('preview.anki.allDecks')}</span>
                        <span className={styles.count}>{collection.total_cards}</span>
                    </button>
                    {collection.decks.map((entry) => (
                        <button
                            key={entry.name}
                            type="button"
                            onClick={() => setDeck(entry.name)}
                            aria-pressed={deck === entry.name}
                            className={`vw-row${deck === entry.name ? ' is-active' : ''}`}
                        >
                            <span className="vw-row-name">{entry.name}</span>
                            <span className={styles.count}>{entry.cards}</span>
                        </button>
                    ))}
                </div>
            </div>

            <div className={styles.content}>
                <div className={`vw-note ${styles.summary}`}>
                    {t('preview.anki.summary', { notes: collection.total_notes, cards: collection.total_cards })}
                </div>
                <div className={`vw-scroll ${styles.gridScroll}`}>
                    <table className="vw-table vw-table--grid">
                        <thead>
                            <tr>
                                <th>{t('preview.anki.noteType')}</th>
                                <th>{t('preview.anki.deck')}</th>
                                <th>{t('preview.anki.fields')}</th>
                                <th>{t('preview.anki.tags')}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {shown.map((note, index) => (
                                <tr key={index} className="ui-state-row">
                                    <td className={styles.cell}>{note.model}</td>
                                    <td className={styles.cell}>{note.deck}</td>
                                    <td className={styles.fieldsCell}>
                                        {note.fields.map((field, fieldIndex) => (
                                            <div key={fieldIndex} className={styles.field}>
                                                {ankiFieldText(field) || '\u00a0'}
                                            </div>
                                        ))}
                                    </td>
                                    <td className={styles.cell}>{note.tags}</td>
                                </tr>
                            ))}
                            {shown.length === 0 && (
                                <tr>
                                    <td colSpan={4} className={styles.emptyCell}>{t('preview.anki.noNotes')}</td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                    {collection.truncated && (
                        <div className="vw-note vw-note--ruled-top">
                            {t('preview.anki.firstNotes', { count: collection.notes.length })}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};

export default AnkiPreview;
