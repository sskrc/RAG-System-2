import React from 'react';
import styles from './ModalTarget.module.css';

/** The file a dialog is about: what it is to the dialog, and its name. */
const ModalTarget: React.FC<{ label: string; name: string }> = ({ label, name }) => (
    <div className={styles.target}>
        <p className={styles.label}>{label}</p>
        <p className={styles.name}>{name}</p>
    </div>
);

export default ModalTarget;
