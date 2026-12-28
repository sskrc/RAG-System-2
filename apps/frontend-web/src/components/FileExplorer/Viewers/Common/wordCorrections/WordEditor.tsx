import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { errorStatus } from '../../../../../lib/api';
import { ShortcutModalScope } from '../../../../../shortcuts';
import styles from './WordEditor.module.css';

interface WordEditorProps {
    /** What stands there now. */
    text: string;
    label: string;
    /** Rejects when the change did not go through; the editor stays, with what was typed. */
    onSave: (text: string) => Promise<void>;
    onCancel: () => void;
    /** Over a picture: the colors of the plates drawn on it. */
    onMedia?: boolean;
}

/** The field a line of a transcript, or a block of a picture's text, is corrected in. */
const WordEditor: React.FC<WordEditorProps> = ({ text, label, onSave, onCancel, onMedia = false }) => {
    const { t } = useTranslation();
    const [draft, setDraft] = useState(text);
    const [saving, setSaving] = useState(false);
    const [failure, setFailure] = useState<'changed' | 'failed' | null>(null);

    const save = async () => {
        if (saving) return;
        if (draft.trim() === text.trim()) {
            onCancel();
            return;
        }
        setSaving(true);
        setFailure(null);
        try {
            await onSave(draft);
        } catch (error) {
            console.error('Failed to correct the words of a file:', error);
            setFailure(errorStatus(error) === 409 ? 'changed' : 'failed');
            setSaving(false);
        }
    };

    return (
        <div className={`no-preview-zoom ${styles.editor}`}>
            {/* The keys are the field's: Escape leaves it, not the preview around it. */}
            <ShortcutModalScope onClose={() => { if (!saving) onCancel(); }} />
            <textarea
                className={`glass-input ${styles.field} ${onMedia ? styles.fieldOnMedia : ''}`}
                value={draft}
                rows={3}
                autoFocus
                onFocus={(event) => event.target.setSelectionRange(event.target.value.length, event.target.value.length)}
                aria-label={label}
                placeholder={t('preview.words.emptyRemoves')}
                readOnly={saving}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.nativeEvent.isComposing) return;
                    event.preventDefault();
                    void save();
                }}
            />
            {failure && (
                <div role="alert" className={`${styles.failure} ${onMedia ? styles.failureOnMedia : ''}`}>
                    {t(failure === 'changed' ? 'preview.words.changed' : 'preview.words.failed')}
                </div>
            )}
            <div className={styles.actions}>
                <button type="button" className={`${styles.action} ${onMedia ? styles.actionOnMedia : 'ui-secondary-action'}`} onClick={onCancel} disabled={saving}>
                    {t('common.cancel')}
                </button>
                <button type="button" className={`${styles.action} ${onMedia ? `${styles.actionOnMedia} ${styles.primaryOnMedia}` : 'ui-primary-action'}`} onClick={() => void save()} disabled={saving} aria-busy={saving}>
                    {t('common.save')}
                </button>
            </div>
        </div>
    );
};

export default WordEditor;
