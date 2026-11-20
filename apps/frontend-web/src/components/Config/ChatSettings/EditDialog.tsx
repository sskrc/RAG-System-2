import React, { useId } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useModalLayer } from '../../../hooks/useModalLayer';
import styles from './EditDialog.module.css';

/**
 * The dialog the chat's settings edit one row in. It is drawn into `body`, not
 * inside the settings form: the form's own Enter and submit are not this
 * dialog's.
 */
const EditDialog: React.FC<{
    title: string;
    error?: string | null;
    onSave: () => void;
    onClose: () => void;
    children: React.ReactNode;
}> = ({ title, error, onSave, onClose, children }) => {
    const { t } = useTranslation();
    const layerRef = useModalLayer('all', { onEscape: onClose });
    const titleId = useId();
    return createPortal(
        <div
            className="modal-backdrop modal-backdrop--center"
            ref={layerRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
        >
            <div className={`modal-sheet ${styles.sheet}`}>
                <h4 id={titleId} className={styles.sheetTitle}>{title}</h4>
                <div className={styles.sheetBody}>{children}</div>
                {error && <p className={styles.error} role="alert">{error}</p>}
                <div className={styles.sheetFoot}>
                    <button type="button" className="ui-secondary-action" onClick={onClose}>{t('common.cancel')}</button>
                    <button type="button" className="ui-primary-action" onClick={onSave}>{t('common.save')}</button>
                </div>
            </div>
        </div>,
        document.body,
    );
};

export default EditDialog;
