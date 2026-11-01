import React from 'react';
import { Languages } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import SelectMenu, { type SelectMenuOption } from '@rag-system/ui-kit/components/SelectMenu';
import { SUBTITLE_LANGUAGES } from './subtitleLanguages';
import styles from './SubtitleLanguageMenu.module.css';

/** The value for "the file's own subtitles". */
const ORIGINAL = 'original';

interface SubtitleLanguageMenuProps {
    /** The language chosen, `null` for the original. */
    lang: string | null;
    onChange: (lang: string | null) => void;
}

/** The transcript panel's language for the subtitles (chat-features-2026-10-22.md I2). */
const SubtitleLanguageMenu: React.FC<SubtitleLanguageMenuProps> = ({ lang, onChange }) => {
    const { t } = useTranslation();
    const options: SelectMenuOption[] = [
        { value: ORIGINAL, label: t('preview.subtitleLanguageOriginal'), meta: t('preview.subtitleLanguageOriginalMeta') },
        ...SUBTITLE_LANGUAGES.map(({ tag, name }) => ({ value: tag, label: name })),
    ];
    return (
        <div className={styles.menu} title={t('preview.subtitleLanguage')}>
            <SelectMenu
                compact
                icon={Languages}
                value={lang ?? ORIGINAL}
                options={options}
                onChange={(value) => onChange(value === ORIGINAL ? null : value)}
                ariaLabel={t('preview.subtitleLanguage')}
            />
        </div>
    );
};

export default SubtitleLanguageMenu;
