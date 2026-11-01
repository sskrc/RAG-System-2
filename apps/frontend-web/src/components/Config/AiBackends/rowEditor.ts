import type { TFunction } from 'i18next';
import type { SelectMenuOption } from '@rag-system/ui-kit/components/SelectMenu';
import type { AiServiceKind, BackendRow } from './kinds';
import type { AiBackendRowStatus } from './rowStatus';

/** What each block of a row's fields is handed. */
export interface RowEditorProps {
    row: BackendRow;
    kind: AiServiceKind | undefined;
    /** Absent for a row not saved yet, and on the setup page. */
    status: AiBackendRowStatus | undefined;
    disabled: boolean;
    /** Prefix for the fields' ids, so each `<label htmlFor>` finds its own row's control. */
    idPrefix: string;
    /** Merge `patch` into the row and take the `drop` fields out of it. */
    onPatch: (patch: Partial<BackendRow>, drop?: (keyof BackendRow)[]) => void;
}

/** A tri-state select's value for an optional boolean field. */
export const triState = (value: boolean | undefined): 'auto' | 'on' | 'off' => (value === undefined ? 'auto' : value ? 'on' : 'off');

/** The select of an optional boolean field: automatic, on, off. */
export const triOptions = (t: TFunction, key: 'images' | 'confirmReads', autoLabel: string): SelectMenuOption<'auto' | 'on' | 'off'>[] => [
    { value: 'auto', label: autoLabel },
    { value: 'on', label: t(`settings.aiBackends.${key}.on`) },
    { value: 'off', label: t(`settings.aiBackends.${key}.off`) },
];
