import { useState } from 'react';
import type { AdvancedCapabilities, AdvancedConversion } from '../../../types/conversionAdvanced.generated';
import { advancedRequest, containersFor, defaultAdvanced } from './advancedConversion';

/**
 * The advanced mode's settings for the conversion dialog: opened with the
 * defaults of the source's kind, started over when the kind changes, and the
 * request built from them ({@link advancedRequest}).
 */
export const useAdvancedConversion = (
    capabilities: AdvancedCapabilities | null,
    mediaType: string | null,
    presetFormats: string[] | undefined,
) => {
    const [value, setValue] = useState<AdvancedConversion | null>(null);
    const [shownFor, setShownFor] = useState<string | null>(null);
    if (mediaType !== shownFor) {
        setShownFor(mediaType);
        setValue(capabilities && mediaType ? defaultAdvanced(capabilities, mediaType, presetFormats) : null);
    }
    const settings = value ?? (capabilities && mediaType ? defaultAdvanced(capabilities, mediaType, presetFormats) : null);
    const containers = capabilities && mediaType ? containersFor(capabilities, mediaType) : [];
    const container = containers.find((option) => option.id === settings?.container);

    const update = (patch: Partial<AdvancedConversion>) => {
        if (!settings) return;
        setValue({ ...settings, ...patch });
    };

    const request = (): AdvancedConversion | null =>
        settings && mediaType && container ? advancedRequest(settings, container, mediaType) : null;

    return { settings, containers, container, update, request };
};
