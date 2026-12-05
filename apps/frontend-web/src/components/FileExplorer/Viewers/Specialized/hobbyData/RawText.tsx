import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import styles from './RawText.module.css';
import { RAW_TEXT_LIMIT } from './text';

interface RawTextProps {
    /** Decoded lazily: only when the tab is open. */
    decode: () => string;
}

/** The file as written, cut at a size the browser can lay out. */
const RawText: React.FC<RawTextProps> = ({ decode }) => {
    const { t } = useTranslation();
    const { text, cut } = useMemo(() => {
        const all = decode();
        return all.length > RAW_TEXT_LIMIT ? { text: all.slice(0, RAW_TEXT_LIMIT), cut: true } : { text: all, cut: false };
    }, [decode]);
    return (
        <div className={`vw-scroll ${styles.root}`}>
            {cut && <div className={styles.note}>{t('preview.hobbyData.rawCut', { n: RAW_TEXT_LIMIT.toLocaleString() })}</div>}
            <pre className={`vw-code ${styles.pre}`}>{text}</pre>
        </div>
    );
};

export default RawText;
