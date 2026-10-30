import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

export type NewItemKind = 'folder' | 'file';

/**
 * The name being typed for a new folder (or file) in a listing: the row that
 * asks for it, its text and its input. The explorer and the shared page both
 * show that row, so both keep it here; what creating does with the name
 * (their own routes) is theirs.
 */
export const useNewItemDraft = () => {
    const { t } = useTranslation();
    const [creating, setCreating] = useState(false);
    const [kind, setKind] = useState<NewItemKind>('folder');
    const [name, setName] = useState(t('hooks.newFolderDefault'));
    const inputRef = useRef<HTMLInputElement>(null);

    const defaultName = (itemKind: NewItemKind) => (
        itemKind === 'file' ? t('hooks.newFileDefault') : t('hooks.newFolderDefault')
    );

    /** Ask for a name: the row appears with the default one selected. */
    const begin = (itemKind: NewItemKind = 'folder') => {
        setKind(itemKind);
        setCreating(true);
        setName(defaultName(itemKind));
        setTimeout(() => inputRef.current?.select(), 50);
    };

    /** Stop asking (the name typed stays until the next `begin`). */
    const cancel = () => setCreating(false);

    /** Done, created or not: stop asking and put the default name back. */
    const finish = () => {
        setCreating(false);
        setName(defaultName(kind));
    };

    return { creating, kind, name, setName, inputRef, begin, cancel, finish };
};
